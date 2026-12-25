import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  ClaudeStreamJsonConnection,
  ClaudeStreamJsonConnectionHandlers
} from '../../../../claude/claude-stream-json-connection'
import { ClaudeStructuredSessionAdapter } from '../../../../claude/structured/claude-structured-session-adapter'
import {
  CLAUDE_STRUCTURED_BASE_OPTIONS,
  type ClaudeStructuredLaunch
} from '../../../../claude/structured/launch/claude-structured-launch-resolution'
import { activeProviderContext } from '../../../../../shared/agent-session/conversation-context/agent-session-provider-context'
import { readTestJournalSnapshot } from '../../../agent-session-journal/chat-reads/journal-observation.test-support'
import { withObservedProviderExit } from '../../startup/structured-agent-session-failure-text'
import {
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

// After an account switch the next send cold-starts Claude, whose keychain read can time out on a
// loaded host and answer initialize with `tokenSource: "none"` for a signed-in account. Through the
// real host and the real Claude adapter (its eager initialize for conversation naming included),
// with only the CLI scripted, that start runs once more before the send says it is not signed in.

/** How a scripted Claude CLI answers initialize: signed in, signed out, or gone before answering. */
type Answer = 'ready' | 'none' | 'exited'

const ACCOUNT_HOME = '/private-fixture/claude'
const OTHER_ACCOUNT_HOME = '/private-fixture/claude-other'

const LAUNCH: ClaudeStructuredLaunch = {
  pathToClaudeCodeExecutable: '/usr/local/bin/claude',
  options: { ...CLAUDE_STRUCTURED_BASE_OPTIONS, sessionId: THREAD },
  cwd: '/private-fixture/workspace',
  claudeConfigDir: ACCOUNT_HOME,
  providerSessionId: THREAD,
  resumeLeafUuid: null,
  resumesTranscript: false,
  cliFlag: async () => 'supported',
  continuesChain: false
}

const INITIALIZED = {
  commands: [],
  output_style: 'default',
  available_output_styles: ['default'],
  models: []
}

/** One scripted CLI process: its initialize answer, what it was sent and how it ended. An
 *  `exited` one holds initialize until `exit()`, which ends it once as a real CLI's exit does. */
function scriptedConnection(answer: Answer, handlers: ClaudeStreamJsonConnectionHandlers) {
  const sent: Record<string, unknown>[] = []
  const exitVerdict: ClaudeStreamJsonConnection['exitVerdict'] = { root: 'live', tree: 'live' }
  const exited = Promise.withResolvers<Error>()
  const initialized = Promise.withResolvers<Record<string, unknown>>()
  let ended = false
  /** Its one ending: every later close or exit finds it ended and reports nothing again. */
  const end = (error: Error, exit?: { expected: boolean }): boolean => {
    if (ended) {
      return false
    }
    ended = true
    exitVerdict.root = 'exited'
    exitVerdict.tree = 'exited'
    handlers.onExit?.(error, exit)
    exited.resolve(error)
    return true
  }
  const close = vi.fn(async () => {
    end(new Error('closed'), { expected: true })
    return true
  })
  /** The CLI exits on its own before it answers initialize, as the SDK reports it. */
  const exit = (): void => {
    if (ended) {
      return
    }
    const observed = withObservedProviderExit(new Error('Claude Code process exited with code 1'))
    handlers.onFault?.(observed)
    end(observed)
    initialized.reject(
      Object.assign(new Error('Claude Code process exited with code 1'), {
        errorClass: 'process_exited_nonzero'
      })
    )
  }
  if (answer !== 'exited') {
    initialized.resolve({
      ...INITIALIZED,
      account:
        answer === 'none' ? { tokenSource: 'none', apiKeySource: 'none' } : { tokenSource: 'x' }
    })
  }
  // Read before any exit, as the adapter's own startup reads it.
  initialized.promise.catch(() => {})
  const renameSession = vi.fn(async (_name: string) => {})
  const connection: ClaudeStreamJsonConnection = {
    pid: 4242,
    spawned: Promise.resolve(),
    get closed() {
      return ended
    },
    exitVerdict,
    exited: exited.promise,
    send: async (message, beforeDispatch) => {
      await beforeDispatch?.()
      sent.push(message)
      if (message.type === 'user') {
        // Claude echoes a prompt it took, which settles its delivery.
        queueMicrotask(() => handlers.onMessage?.({ ...message, isReplay: true }))
      }
    },
    close,
    interrupt: () => Promise.resolve(undefined),
    cancelAsyncMessage: async () => false,
    setModel: async () => {},
    setPermissionMode: async () => {},
    applyFlagSettings: async () => {},
    stopTask: async () => {},
    backgroundTask: async () => false,
    supportedModels: async () => [],
    mcpServerStatus: async () => [],
    initializationResult: () => initialized.promise,
    getSettings: async () => ({}),
    getContextUsage: async () => ({
      categories: [],
      totalTokens: 0,
      maxTokens: 200_000,
      rawMaxTokens: 200_000,
      percentage: 0,
      model: 'claude-haiku-4-5-20251001',
      isAutoCompactEnabled: true,
      memoryFiles: [],
      mcpTools: [],
      agents: []
    }),
    renameSession
  }
  return { answer, connection, sent, close, exit, renameSession }
}

/** The real Claude adapter over scripted CLI processes; each start takes the next answer, and its
 *  agent's generation names its place in the script. */
function scriptedClaude(
  answers: Answer[],
  record: () => QueuedMessageTestRig | undefined,
  accountHome: (launch: number) => string
) {
  const processes: ReturnType<typeof scriptedConnection>[] = []
  const launches: string[] = []
  const adapter = new ClaudeStructuredSessionAdapter({
    resolveLaunch: async ({ identity }) => {
      const saved = record()?.store.getRecord(identity.sessionId)
      const head = saved ? activeProviderContext(saved).head?.handle : undefined
      const claudeConfigDir = accountHome(launches.length)
      launches.push(claudeConfigDir)
      // A start after the first continues the chat's own chain, as Claude's launch resolution does.
      return { ...LAUNCH, claudeConfigDir, continuesChain: head?.nativeId === THREAD }
    },
    // Naming runs, so every start takes the eager initialize path.
    namingInputs: async () => ({
      command: LAUNCH.pathToClaudeCodeExecutable,
      cwd: LAUNCH.cwd,
      home: resolve(LAUNCH.cwd, LAUNCH.claudeConfigDir),
      env: {},
      extraArgs: {}
    }),
    namingRecord: (id) => record()?.store.getRecord(id),
    mintAcquisitionGeneration: () => `start-${processes.length - 1}`,
    // Claude's echo of a prompt settles its delivery after the write, as the runtime wires it.
    onDispatchSettledLate: (settlement) => {
      void record()
        ?.host.settleLateDispatch(settlement)
        .catch(() => {})
    },
    openConnection: async (_launch, handlers) => {
      const started = scriptedConnection(answers[processes.length] ?? 'ready', handlers ?? {})
      processes.push(started)
      return started.connection
    }
  })
  return { adapter, processes, launches }
}

let rig: QueuedMessageTestRig | undefined

afterEach(async () => {
  await rig?.dispose()
  rig = undefined
})

/** A Claude chat whose agent started signed in, then was let go as an account switch does. */
async function chatAfterSwitch(
  answers: Answer[],
  /** The account home each launch resolves to, by its place among the chat's launches. */
  accountHome: (launch: number) => string = () => ACCOUNT_HOME
) {
  const claude = scriptedClaude(['ready', ...answers], () => rig, accountHome)
  rig = await createQueuedMessageTestRig({ agent: 'claude', hostDeps: { adapter: claude.adapter } })
  const current = rig
  const session = () => current.host.collaboratorsForTests().sessions.get(SESSION)
  await eventually(() => expect(session()?.child?.phase).toBe('ready'))
  const { lifetime } = current.host.collaboratorsForTests()
  await current.host.serialize(SESSION, () =>
    lifetime.stopAgent(SESSION, { cause: 'evict', resting: true })
  )
  await eventually(() => expect(session()?.child).toBeFalsy())
  // The agent the chat started with is out of the script from here on.
  const starts = () => claude.processes.slice(1)
  /** Each start scripted to exit does so once the host has published its agent, so the exit
   *  lands while the start waits on its answer. */
  const exitWhenPublished = async () => {
    for (const [index, answer] of answers.entries()) {
      if (answer === 'exited') {
        await eventually(() => expect(session()?.child?.generation).toBe(`start-${index + 1}`))
        starts()[index]!.exit()
      }
    }
  }
  const failureRows = async () =>
    (await readTestJournalSnapshot(session()!.journal)).items.flatMap((item) =>
      item.body.kind === 'status' && item.body.failure ? [item.body.failure.kind] : []
    )
  /** The send once its row is written and no longer pending. */
  const settled = async (id: string) => {
    await eventually(async () => {
      const submission = await current.submission(id)
      expect(submission).toBeDefined()
      expect(submission?.dispatchState).not.toBe('pending')
    })
    return current.submission(id)
  }
  return { rig: current, claude, starts, session, exitWhenPublished, failureRows, settled }
}

describe('a send after an account switch, when Claude first answers that it is not signed in', () => {
  it('starts once more and sends, with no failure row', async () => {
    const chat = await chatAfterSwitch(['none', 'ready'])
    const sent = chat.rig.send('fix the build')
    expect(await sent.result).toMatchObject({ ok: true })
    await eventually(() => expect(chat.starts().at(-1)?.sent.length).toBe(1))
    expect(chat.starts().map((start) => start.answer)).toEqual(['none', 'ready'])
    expect(JSON.stringify(chat.starts()[1]!.sent[0])).toContain('fix the build')
    // Sending ends: the send left the pending state, and nothing was refused.
    expect((await chat.settled(sent.id))?.rejection).toBeUndefined()
    expect(await chat.failureRows()).toEqual([])
    // The answer that may be replayed is left to the host's stop, which closed it.
    expect(chat.starts()[0]!.close).toHaveBeenCalled()
    expect(chat.starts()[0]!.connection.exitVerdict.root).toBe('exited')
  })

  it('names the conversation on the agent that started, not the one that answered first', async () => {
    const chat = await chatAfterSwitch(['none', 'ready'])
    const sent = chat.rig.send('fix the build')
    await eventually(() => expect(chat.starts().at(-1)?.sent.length).toBe(1))
    await chat.settled(sent.id)
    const record = chat.rig.store.getRecord(SESSION)!
    await chat.claude.adapter.nameProviderConversation?.({ record, name: 'Build fix', sequence: 1 })
    expect(chat.starts()[1]!.renameSession).toHaveBeenCalledWith('Build fix', THREAD, undefined)
    expect(chat.starts()[0]!.renameSession).not.toHaveBeenCalled()
  })

  it('says it is not signed in once when the replay answers the same, with no loop', async () => {
    const chat = await chatAfterSwitch(['none', 'none', 'ready'])
    const sent = chat.rig.send('fix the build')
    expect((await chat.settled(sent.id))?.rejection).toMatchObject({ kind: 'notSignedIn' })
    expect((await chat.rig.submission(sent.id))?.dispatchState).toBe('rejected')
    expect(chat.starts().map((start) => start.answer)).toEqual(['none', 'none'])
    await eventually(async () => expect(await chat.failureRows()).toEqual(['notSignedIn']))
  })

  it('says it is not signed in when that answer first comes on the last attempt', async () => {
    const chat = await chatAfterSwitch(['exited', 'exited', 'exited', 'exited', 'none', 'ready'])
    const sent = chat.rig.send('fix the build')
    await chat.exitWhenPublished()
    expect((await chat.settled(sent.id))?.rejection).toMatchObject({ kind: 'notSignedIn' })
    expect(chat.starts().map((start) => start.answer)).toEqual([
      'exited',
      'exited',
      'exited',
      'exited',
      'none'
    ])
    await eventually(async () => expect(await chat.failureRows()).toEqual(['notSignedIn']))
  })

  it('ends on its spent replay when the same answer comes back on the last attempt', async () => {
    const chat = await chatAfterSwitch(['none', 'exited', 'exited', 'exited', 'none', 'ready'])
    const sent = chat.rig.send('fix the build')
    await chat.exitWhenPublished()
    expect((await chat.settled(sent.id))?.rejection).toMatchObject({ kind: 'notSignedIn' })
    // Five attempts and no sixth: the one replay was spent on the first answer.
    expect(chat.starts().map((start) => start.answer)).toEqual([
      'none',
      'exited',
      'exited',
      'exited',
      'none'
    ])
    await eventually(async () => expect(await chat.failureRows()).toEqual(['notSignedIn']))
  })

  it('does not start another account chosen before the replay launches', async () => {
    // The person picks another account after the first answer was read and its replay allowed,
    // so only the replay's own launch resolves to it.
    const chat = await chatAfterSwitch(['none', 'ready'], (launch) =>
      launch < 2 ? ACCOUNT_HOME : OTHER_ACCOUNT_HOME
    )
    const sent = chat.rig.send('fix the build')
    expect((await chat.settled(sent.id))?.rejection).toMatchObject({ kind: 'notSignedIn' })
    // The replay resolved its launch to the other account and stopped before spawning it.
    expect(chat.claude.launches.slice(1)).toEqual([ACCOUNT_HOME, OTHER_ACCOUNT_HOME])
    expect(chat.starts().map((start) => start.answer)).toEqual(['none'])
    await eventually(async () => expect(await chat.failureRows()).toEqual(['notSignedIn']))
  })
})
