import { Readable } from 'node:stream'
import { expect, it } from 'vitest'
import { codexProviderHandle } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { jsonProperty } from '#shared/json-stream/json-value-property'
import { readTestJournalItems } from '../../../native-chat/agent-session-journal/chat-reads/journal-observation.test-support'
import {
  CodexAppServerTimeoutError,
  CodexAppServerUnsupportedError
} from '../../app-server/codex-app-server-request-error'
import { codexConnectionRelay } from '../../app-server/codex-app-server-relay'
import { RelayedProviderOutput } from '../../../provider-relay/relayed-provider-output'
import { createCodexJournalTranslator } from '../journal/codex-structured-journal-translation'
import {
  CODEX_COMMAND_APPROVAL_METHOD,
  CodexPromptRegistry
} from '../prompts/codex-prompt-registry'
import { CodexStructuredSessionAdapter } from '../session-lifecycle/codex-structured-session-adapter'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'
import { chat, SESSION, THREAD, turn } from '../threads/codex-thread-catch-up-contract-test-fixture'
import {
  restateKeptCodexBackgroundWork,
  seedKeptCodexCommandOutput
} from '../threads/codex-kept-turn-ordinals'
import { CodexBackgroundTaskTracker } from './codex-background-task-tracker'
import { settleCodexUnprovenCommands } from './codex-background-terminals'

const DEV = {
  type: 'commandExecution',
  id: 'dev',
  status: 'inProgress',
  source: 'unifiedExecStartup',
  processId: 'p-dev',
  command: 'npm run dev'
}

const TRUNCATED_BYTES = 16 * 1024

type Chat = Awaited<ReturnType<typeof chat>>

const newChat = async (): Promise<Chat> => {
  const c = await chat({ now: 1_700_000_000_000 })
  await c.open([turn(0)])
  return c
}

const translatorFor = (c: Chat) =>
  createCodexJournalTranslator({
    sink: c.deferred.sink,
    sessionId: SESSION,
    primaryThreadId: () => THREAD
  })

const send = (
  translator: ReturnType<typeof translatorFor>,
  method: string,
  params: Record<string, unknown>
) =>
  translator.handle({
    type: 'notification',
    sessionId: SESSION,
    threadId: THREAD,
    method,
    params: { turnId: 'turn-0', ...params }
  })

const cardsOf = async (c: Chat) => {
  await c.deferred.drained()
  return (await readTestJournalItems(c.journal)).flatMap(({ body }) =>
    body.kind === 'tool-call' ? [body] : []
  )
}

/** Every step after the fake answer is a microtask, so one event-loop turn finishes the check. */
const checked = () => new Promise((resolve) => setImmediate(resolve))

/** `dev` outlived the latest turn; `old` is from an earlier turn, so only its id was carried. */
async function reattach(
  answer: (prompts: CodexPromptRegistry) => unknown,
  {
    status = 'completed',
    approvalFor,
    in: c,
    generation = 'g1',
    replay
  }: {
    status?: string
    approvalFor?: string
    in?: Chat
    generation?: string
    replay?: (translator: ReturnType<typeof translatorFor>) => void
  } = {}
) {
  const at = c ?? (await newChat())
  const translator = translatorFor(at)
  const [identity] = translator.seedRunningItems(THREAD, 'turn-0', [DEV])
  await seedKeptCodexCommandOutput(translator, at.journal, [
    {
      threadId: THREAD,
      turnId: 'turn-0',
      status,
      items: [DEV],
      running: [{ itemId: 'dev', identity: identity! }]
    }
  ])
  replay?.(translator)
  const prompts = new CodexPromptRegistry()
  if (approvalFor) {
    prompts.register({
      id: 1,
      method: CODEX_COMMAND_APPROVAL_METHOD,
      params: { threadId: THREAD, turnId: 'turn-0', itemId: approvalFor, approvalId: 'approval-1' }
    })
  }
  const backgroundTasks = new CodexBackgroundTaskTracker(THREAD)
  restateKeptCodexBackgroundWork(
    backgroundTasks,
    [{ threadId: THREAD, turnId: 'turn-0', status, items: [DEV] }],
    [],
    [
      [THREAD, 'dev'],
      [THREAD, 'old']
    ]
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: settling reads only these fields.
  const session = {
    ended: false,
    fence: 1,
    acquisitionGeneration: generation,
    backgroundTasks,
    translator,
    prompts,
    connection: { request: async () => answer(prompts) }
  } as unknown as CodexSession
  settleCodexUnprovenCommands(new Map([[SESSION, session]]), SESSION, session, {})
  await checked()
  return {
    translator,
    open: () => backgroundTasks.relayOpenWork(false).command.map(([, itemId]) => itemId),
    cards: () => cardsOf(at)
  }
}

const list = (data: unknown[]) => () => ({ data, nextCursor: null })

it('ends the rows and cards of restated commands Codex no longer lists', async () => {
  const kept = await reattach(list([]))
  expect(kept.open()).toEqual([])
  const ended = { state: 'failed', endedAs: 'interrupted', input: { command: 'npm run dev' } }
  expect(await kept.cards()).toMatchObject([ended])

  // Output can follow the list that already left the process out, and so can the exit.
  send(kept.translator, 'item/commandExecution/outputDelta', { itemId: 'dev', delta: 'late' })
  kept.translator.flush()
  expect(await kept.cards()).toMatchObject([ended])
  send(kept.translator, 'item/completed', { item: { ...DEV, status: 'completed', exitCode: 0 } })
  expect(await kept.cards()).toMatchObject([{ state: 'completed' }])
})

it('keeps the saved output of a command that ended unseen, on every later reattach', async () => {
  const c = await newChat()
  const first = translatorFor(c)
  send(first, 'item/started', { item: DEV })
  send(first, 'item/commandExecution/outputDelta', { itemId: 'dev', delta: 'x'.repeat(20_000) })
  first.flush()
  const saved = {
    head: 'x'.repeat(TRUNCATED_BYTES),
    truncated: true,
    byteLength: 20_000
  }
  expect(await cardsOf(c)).toMatchObject([{ state: 'running', output: saved }])
  first.dispose()

  const kept = await reattach(list([]), { in: c })
  expect(await kept.cards()).toMatchObject([{ state: 'failed', output: saved }])

  // A crash before the replay was acked hands the start over again, to the next acquisition.
  const again = await reattach(list([]), {
    in: c,
    generation: 'g2',
    replay: (translator) => send(translator, 'item/started', { item: DEV })
  })
  expect(await again.cards()).toMatchObject([{ state: 'failed' }])
})

it('asks Codex only once the held replay is handed over', async () => {
  const c = await newChat()
  const stdout = new Readable({ read() {} })
  const output = new RelayedProviderOutput({
    stdout,
    passWhileHeld: () => false,
    ack: async () => {}
  })
  const lines = [
    { method: 'item/started', params: { item: DEV } },
    ...['a', 'b', 'c'].map((letter) => ({
      method: 'item/commandExecution/outputDelta',
      // Each line fills a hand-over slice, so frames are handled while later ones are still held.
      params: { itemId: 'dev', delta: letter.repeat(70_000) }
    }))
  ]
  lines.forEach(({ method, params }, at) =>
    output.line(
      'relayData',
      at + 1,
      JSON.stringify({ method, params: { threadId: THREAD, turnId: 'turn-0', ...params } })
    )
  )
  let replayed = 0
  const askedAfter: number[] = []
  const asked = Promise.withResolvers<void>()
  const adapter = new CodexStructuredSessionAdapter({
    resolveLaunch: async () => ({
      command: 'codex',
      args: ['app-server'],
      cwd: c.root,
      codexHome: null,
      resumeThreadId: THREAD
    }),
    readProcessStartTime: async () => 1,
    mintAcquisitionGeneration: () => 'g1',
    openConnection: async (_launch, handlers) => {
      stdout.setEncoding('utf8').on('data', (chunk: string) => {
        for (const line of chunk.trim().split('\n')) {
          const { method, params }: { method: string; params: unknown } = JSON.parse(line)
          replayed += 1
          handlers?.onNotification?.(method, params)
        }
      })
      return {
        pid: 42,
        closed: false,
        request: async (method, params) => {
          if (method === 'thread/resume') {
            return { thread: { id: THREAD, turns: [] } }
          }
          if (method === 'thread/turns/list') {
            return { data: [{ ...turn(0), items: [DEV] }], nextCursor: null }
          }
          // The stop probe asks for one terminal; the check reads the whole list.
          if (
            method === 'thread/backgroundTerminals/list' &&
            jsonProperty(params, 'limit') === undefined
          ) {
            askedAfter.push(replayed)
            asked.resolve()
          }
          return { data: [], nextCursor: null }
        },
        notify: () => {},
        respond: () => true,
        respondWithError: () => {},
        close: async () => true,
        relay: codexConnectionRelay({
          child: {
            relayId: 'relay-1',
            handedOff: false,
            attachResult: null,
            holdsOutput: () => output.holding,
            releaseOutput: () => output.release()
          },
          reattached: true
        })
      }
    }
  })
  const identity = {
    sessionId: SESSION,
    workspaceId: 'workspace-1',
    hostId: 'local',
    agent: 'codex' as const,
    providerHandle: codexProviderHandle(THREAD)
  }
  await adapter.acquire({ identity, fence: 1, spawnToken: 'spawn-1', events: c.deferred.sink })
  await adapter.open({
    sessionId: SESSION,
    fence: 1,
    acquisitionGeneration: 'g1',
    signal: new AbortController().signal
  })
  await asked.promise
  await checked()
  expect(askedAfter).toEqual([lines.length])
  expect(await cardsOf(c)).toMatchObject([
    { state: 'failed', input: { command: 'npm run dev' }, output: { byteLength: 210_000 } }
  ])
})

it('keeps every restated command the answer cannot prove gone', async () => {
  const fail = (error: Error) => () => {
    throw error
  }
  const answers = {
    listed: list([
      { processId: 'p-dev', itemId: 'dev' },
      { processId: 'p-old', itemId: 'old' }
    ]),
    'listed without items by an older Codex': list([{ processId: 'p-dev' }]),
    'timed out': fail(new CodexAppServerTimeoutError('timeout')),
    unsupported: fail(new CodexAppServerUnsupportedError('method not found')),
    failed: fail(new Error('pipe closed')),
    'sent without a list': () => ({ nextCursor: null }),
    'missing a process': list([{ itemId: 'other' }]),
    'cut off by an unreadable cursor': () => ({ data: [], nextCursor: 7 })
  }
  for (const [name, answer] of Object.entries(answers)) {
    expect([name, (await reattach(answer)).open()]).toEqual([name, ['old', 'dev']])
  }
  expect((await reattach(list([]), { status: 'inProgress' })).open()).toEqual(['old', 'dev'])
  expect((await reattach(list([]), { approvalFor: 'old' })).open()).toEqual(['old'])
  const approvedMeanwhile = (prompts: CodexPromptRegistry) => {
    prompts.clear()
    return list([])()
  }
  expect((await reattach(approvedMeanwhile, { approvalFor: 'old' })).open()).toEqual(['old'])
})

it('reconciles a background command that exits silently after the first check found it running', async () => {
  const c = await newChat()
  const prior = translatorFor(c)
  send(prior, 'item/started', { item: DEV })
  prior.flush()
  prior.dispose()

  let listed: unknown[] = [{ processId: 'p-dev', itemId: 'dev', command: 'npm run dev' }]
  let listCalls = 0
  let releasePendingList: (() => void) | undefined
  let gateNextList = false
  const childWork: unknown[] = []
  const adapter = new CodexStructuredSessionAdapter({
    resolveLaunch: async () => ({
      command: 'codex',
      args: ['app-server'],
      cwd: c.root,
      codexHome: null,
      resumeThreadId: THREAD
    }),
    readProcessStartTime: async () => 1,
    mintAcquisitionGeneration: () => 'g1',
    onChildWorkEvidence: (_sessionId, evidence) => childWork.push(...evidence),
    openConnection: async () => ({
      pid: 42,
      closed: false,
      request: async (method, params) => {
        if (method === 'thread/resume') {
          return { thread: { id: THREAD, turns: [] } }
        }
        if (method === 'thread/turns/list') {
          return { data: [{ ...turn(0), items: [DEV] }], nextCursor: null }
        }
        if (
          method === 'thread/backgroundTerminals/list' &&
          jsonProperty(params, 'limit') === undefined
        ) {
          listCalls += 1
          if (gateNextList) {
            gateNextList = false
            await new Promise<void>((resolve) => {
              releasePendingList = resolve
            })
          }
          return { data: listed, nextCursor: null }
        }
        return { data: [], nextCursor: null }
      },
      notify: () => {},
      respond: () => true,
      respondWithError: () => {},
      close: async () => true,
      relay: codexConnectionRelay({
        child: {
          relayId: 'relay-1',
          handedOff: false,
          attachResult: null,
          holdsOutput: () => false,
          releaseOutput: () => Promise.resolve()
        },
        reattached: true
      })
    })
  })
  const identity = {
    sessionId: SESSION,
    workspaceId: 'workspace-1',
    hostId: 'local',
    agent: 'codex' as const,
    providerHandle: codexProviderHandle(THREAD)
  }
  await adapter.acquire({ identity, fence: 1, spawnToken: 'spawn-1', events: c.deferred.sink })
  await adapter.open({
    sessionId: SESSION,
    fence: 1,
    acquisitionGeneration: 'g1',
    signal: new AbortController().signal
  })
  await checked()
  expect(listCalls).toBe(1)
  expect(adapter.relayOpenWork(SESSION, false)?.command).toEqual([[THREAD, 'dev']])
  expect(await cardsOf(c)).toMatchObject([{ state: 'running', input: { command: 'npm run dev' } }])
  childWork.length = 0

  // Command exits silently while the chat stays idle; overlapping sweeps share one in-flight check.
  listed = []
  gateNextList = true
  expect(adapter.reconcileStaleChildWork(SESSION)).toBe(false)
  expect(adapter.reconcileStaleChildWork(SESSION)).toBe(false)
  expect(listCalls).toBe(2)
  releasePendingList?.()
  await checked()

  expect(adapter.relayOpenWork(SESSION, false)?.command).toEqual([])
  expect(childWork).toMatchObject([
    { type: 'removed', handle: { idKind: 'task_id', id: 'codex-command:primary:dev' } }
  ])
  expect(await cardsOf(c)).toMatchObject([
    { state: 'failed', endedAs: 'interrupted', input: { command: 'npm run dev' } }
  ])

  // Once cleared, later idle sweeps send no further terminal list requests.
  expect(adapter.reconcileStaleChildWork(SESSION)).toBe(false)
  await checked()
  expect(listCalls).toBe(2)
})
