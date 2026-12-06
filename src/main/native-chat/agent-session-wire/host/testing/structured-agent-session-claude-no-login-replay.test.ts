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
import { readTestJournalSnapshot } from '../../../agent-session-journal/journal-observation.test-support'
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

const LAUNCH: ClaudeStructuredLaunch = {
  pathToClaudeCodeExecutable: '/usr/local/bin/claude',
  options: { ...CLAUDE_STRUCTURED_BASE_OPTIONS, sessionId: THREAD },
  cwd: '/private-fixture/workspace',
  claudeConfigDir: '/private-fixture/claude',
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

/** One scripted CLI process: its initialize answer, what it was sent and how it was ended. */
function scriptedConnection(answer: Answer, handlers: ClaudeStreamJsonConnectionHandlers) {
  const sent: Record<string, unknown>[] = []
  const exitVerdict: ClaudeStreamJsonConnection['exitVerdict'] = { root: 'live', tree: 'live' }
  const exited = withObservedProviderExit(new Error('Claude Code process exited with code 1'))
  const close = vi.fn(async () => {
    exitVerdict.root = 'exited'
    exitVerdict.tree = 'exited'
    handlers.onExit?.(new Error('closed'), { expected: true })
    return true
  })
  const renameSession = vi.fn(async (_name: string) => {})
  const connection: ClaudeStreamJsonConnection = {
    pid: 4242,
    spawned: Promise.resolve(),
    closed: false,
    exitVerdict,
    ...(answer === 'exited' ? { exited: Promise.resolve(exited) } : {}),
    send: async (message, beforeDispatch) => {
      await beforeDispatch?.()
      sent.push(message)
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
    initializationResult: async () => {
      if (answer === 'exited') {
        // The SDK's report of a process that ended before it answered.
        throw Object.assign(new Error('Claude Code process exited with code 1'), {
          errorClass: 'process_exited_nonzero'
        })
      }
      return {
        ...INITIALIZED,
        account:
          answer === 'none' ? { tokenSource: 'none', apiKeySource: 'none' } : { tokenSource: 'x' }
      }
    },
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
  if (answer === 'exited') {
    exitVerdict.root = 'exited'
    exitVerdict.tree = 'exited'
    queueMicrotask(() => handlers.onFault?.(exited))
  }
  return { answer, connection, sent, close, renameSession }
}

/** The real Claude adapter over scripted CLI processes; each start takes the next answer. */
function scriptedClaude(answers: Answer[], record: () => QueuedMessageTestRig | undefined) {
  const processes: ReturnType<typeof scriptedConnection>[] = []
  const adapter = new ClaudeStructuredSessionAdapter({
    resolveLaunch: async () => LAUNCH,
    // Naming runs, so every start takes the eager initialize path.
    namingInputs: async () => ({
      command: LAUNCH.pathToClaudeCodeExecutable,
      cwd: LAUNCH.cwd,
      home: resolve(LAUNCH.cwd, LAUNCH.claudeConfigDir),
      env: {},
      extraArgs: {}
    }),
    namingRecord: (id) => record()?.store.getRecord(id),
    openConnection: async (_launch, handlers) => {
      const started = scriptedConnection(answers[processes.length] ?? 'ready', handlers ?? {})
      processes.push(started)
      return started.connection
    }
  })
  return { adapter, processes }
}

let rig: QueuedMessageTestRig | undefined

afterEach(async () => {
  await rig?.dispose()
  rig = undefined
})

/** A Claude chat whose agent started signed in, then was let go as an account switch does. */
async function chatAfterSwitch(answers: Answer[]) {
  const claude = scriptedClaude(['ready', ...answers], () => rig)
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
  const failureRows = async () =>
    (await readTestJournalSnapshot(session()!.journal)).items.flatMap((item) =>
      item.body.kind === 'status' && item.body.failure ? [item.body.failure.kind] : []
    )
  return { rig: current, claude, starts, session, failureRows }
}

describe('a send after an account switch, when Claude first answers that it is not signed in', () => {
  it('starts once more and sends, with no failure row', async () => {
    const chat = await chatAfterSwitch(['none', 'ready'])
    const sent = chat.rig.send('fix the build')
    expect(await sent.result).toMatchObject({ ok: true })
    await eventually(() => expect(chat.starts().at(-1)?.sent.length).toBe(1))
    expect(chat.starts().map((start) => start.answer)).toEqual(['none', 'ready'])
    expect(JSON.stringify(chat.starts()[1].sent[0])).toContain('fix the build')
    // Sending ends: the send left the pending state, and nothing was refused.
    await eventually(async () =>
      expect((await chat.rig.submission(sent.id))?.dispatchState).not.toBe('pending')
    )
    expect((await chat.rig.submission(sent.id))?.rejection).toBeUndefined()
    expect(await chat.failureRows()).toEqual([])
    // The answer that may be replayed is left to the host's stop, which closed it once.
    expect(chat.starts()[0].close).toHaveBeenCalledTimes(1)
  })

  it('names the conversation on the agent that started, not the one that answered first', async () => {
    const chat = await chatAfterSwitch(['none', 'ready'])
    const sent = chat.rig.send('fix the build')
    await eventually(() => expect(chat.starts().at(-1)?.sent.length).toBe(1))
    await eventually(async () =>
      expect((await chat.rig.submission(sent.id))?.dispatchState).not.toBe('pending')
    )
    const record = chat.rig.store.getRecord(SESSION)!
    await chat.claude.adapter.nameProviderConversation({ record, name: 'Build fix', sequence: 1 })
    expect(chat.starts()[1].renameSession).toHaveBeenCalledWith('Build fix', THREAD, undefined)
    expect(chat.starts()[0].renameSession).not.toHaveBeenCalled()
  })

  it('says it is not signed in once when the replay answers the same, with no loop', async () => {
    const chat = await chatAfterSwitch(['none', 'none', 'ready'])
    const sent = chat.rig.send('fix the build')
    await eventually(async () =>
      expect((await chat.rig.submission(sent.id))?.dispatchState).toBe('rejected')
    )
    expect((await chat.rig.submission(sent.id))?.rejection).toMatchObject({ kind: 'notSignedIn' })
    expect(chat.starts().map((start) => start.answer)).toEqual(['none', 'none'])
    await eventually(async () => expect(await chat.failureRows()).toEqual(['notSignedIn']))
  })

  it('spends its one replay before the attempt cap ends the start', async () => {
    const chat = await chatAfterSwitch(['exited', 'exited', 'exited', 'exited', 'none', 'ready'])
    const sent = chat.rig.send('fix the build')
    await eventually(async () =>
      expect((await chat.rig.submission(sent.id))?.dispatchState).toBe('rejected')
    )
    expect((await chat.rig.submission(sent.id))?.rejection).toMatchObject({ kind: 'notSignedIn' })
    expect(chat.starts().map((start) => start.answer)).toEqual([
      'exited',
      'exited',
      'exited',
      'exited',
      'none'
    ])
    await eventually(async () => expect(await chat.failureRows()).toEqual(['notSignedIn']))
  })
})
