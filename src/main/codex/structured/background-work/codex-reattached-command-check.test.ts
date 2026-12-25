import { expect, it } from 'vitest'
import { readTestJournalItems } from '../../../native-chat/agent-session-journal/chat-reads/journal-observation.test-support'
import {
  CodexAppServerTimeoutError,
  CodexAppServerUnsupportedError
} from '../../app-server/codex-app-server-request-error'
import { createCodexJournalTranslator } from '../journal/codex-structured-journal-translation'
import {
  CODEX_COMMAND_APPROVAL_METHOD,
  CodexPromptRegistry
} from '../prompts/codex-prompt-registry'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'
import { chat, SESSION, THREAD, turn } from '../threads/codex-thread-catch-up-contract-test-fixture'
import { restateKeptCodexBackgroundWork } from '../threads/codex-kept-turn-ordinals'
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

/** `dev` outlived the latest turn; `old` is from an earlier turn, so only its id was carried. */
async function reattach(
  answer: () => unknown,
  { status = 'completed', approvalFor }: { status?: string; approvalFor?: string } = {}
) {
  const c = await chat({ now: 1_700_000_000_000 })
  await c.open([turn(0)])
  const translator = createCodexJournalTranslator({
    sink: c.deferred.sink,
    sessionId: SESSION,
    primaryThreadId: () => THREAD
  })
  translator.seedRunningItems(THREAD, 'turn-0', [DEV])
  const prompts = new CodexPromptRegistry()
  if (approvalFor) {
    prompts.register({
      id: 1,
      method: CODEX_COMMAND_APPROVAL_METHOD,
      params: { threadId: THREAD, turnId: 'turn-0', itemId: approvalFor }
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
    backgroundTasks,
    translator,
    prompts,
    connection: { request: async () => answer() }
  } as unknown as CodexSession
  settleCodexUnprovenCommands(new Map([[SESSION, session]]), SESSION, session, {})
  await new Promise((resolve) => setTimeout(resolve, 0))
  return {
    translator,
    open: () => backgroundTasks.relayOpenWork(false).command.map(([, itemId]) => itemId),
    cards: async () => {
      await c.deferred.drained()
      return (await readTestJournalItems(c.journal)).flatMap(({ body }) =>
        body.kind === 'tool-call' ? [body.state] : []
      )
    }
  }
}

const list = (data: unknown[]) => () => ({ data, nextCursor: null })

it('ends the rows and cards of restated commands Codex no longer lists', async () => {
  const kept = await reattach(list([]))
  expect(kept.open()).toEqual([])
  expect(await kept.cards()).toEqual(['failed'])

  // The exit can follow the list that already left the process out.
  kept.translator.handle({
    type: 'notification',
    sessionId: SESSION,
    threadId: THREAD,
    method: 'item/completed',
    params: { turnId: 'turn-0', item: { ...DEV, status: 'completed', exitCode: 0 } }
  })
  expect(await kept.cards()).toEqual(['completed'])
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
    failed: fail(new Error('pipe closed'))
  }
  for (const [name, answer] of Object.entries(answers)) {
    expect([name, (await reattach(answer)).open()]).toEqual([name, ['old', 'dev']])
  }
  expect((await reattach(list([]), { status: 'inProgress' })).open()).toEqual(['old', 'dev'])
  expect((await reattach(list([]), { approvalFor: 'old' })).open()).toEqual(['old'])
})
