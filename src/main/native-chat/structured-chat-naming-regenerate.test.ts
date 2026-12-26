import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  applyCompareAndSetAgentSessionRecordName,
  setAgentSessionRecordUserName,
  type CompareAndSetConversationNameOptions
} from '../runtime/agent-session/records/agent-session-record-conversation-name'
import {
  closeTestAgentSessionDatabase,
  openTestAgentSessionRecordStore
} from '../runtime/agent-session/records/agent-session-record-store-test-harness'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import { agentSessionRecordFixture } from './testing/agent-session-record-test-fixture'
import { createStructuredChatNamingHandler } from './structured-chat-naming'
import type { AgentSessionStatusSummary } from '../../shared/agent-session/agent-session-wire'

const JOURNAL = '1. Fix login\n2. Add retry on 429'

function namedRecord(): AgentSessionRecord {
  return agentSessionRecordFixture({
    sessionId: 's1',
    conversationName: 'My title',
    conversationNameSource: 'user'
  })
}

function harness(args: {
  record?: AgentSessionRecord
  nativeChatAutoName?: boolean
  readJournalFirstPrompt?: () => Promise<string>
  readFirstPrompt?: () => Promise<string>
  generate?: (prompt: string) => Promise<{ name: string } | null>
  onNamed?: () => void
  compareAndSet?: (
    record: AgentSessionRecord,
    name: string | null,
    expected: string | null
  ) => AgentSessionRecord | null
  beforeFirstUserWrite?: () => Promise<void>
}) {
  let record = args.record ?? namedRecord()
  let userNameRev = 0
  let queue: Promise<unknown> = Promise.resolve()
  let blockedFirstWrite = false
  const writes: ('rename' | 'legacy-alias' | 'release')[] = []
  const prompts: string[] = []
  const enqueue = <T>(fn: () => Promise<T> | T): Promise<T> => {
    const run = queue.then(fn)
    queue = run.catch(() => {})
    return run
  }
  const store = {
    getRecord: () => record,
    userNameRevision: () => userNameRev,
    setUserConversationName: (
      _id: string,
      name: string,
      write: 'rename' | 'legacy-alias' | 'release'
    ) =>
      enqueue(async () => {
        if (!blockedFirstWrite && args.beforeFirstUserWrite) {
          blockedFirstWrite = true
          await args.beforeFirstUserWrite()
        }
        writes.push(write)
        const result = setAgentSessionRecordUserName(record, name, write, 1)
        record = result.record
        if (result.applied) {
          userNameRev += 1
        }
        return result
      }),
    compareAndSetConversationName: (
      _id: string,
      name: string | null,
      expected?: string | null,
      contextId?: string | null,
      options?: CompareAndSetConversationNameOptions
    ) =>
      enqueue(() => {
        if (
          options?.expectedUserNameRevision !== undefined &&
          userNameRev !== options.expectedUserNameRevision
        ) {
          return null
        }
        if (args.compareAndSet) {
          const next = args.compareAndSet(record, name, expected ?? null)
          if (next) {
            record = next
          }
          return next
        }
        const next = applyCompareAndSetAgentSessionRecordName(
          record,
          name,
          expected,
          contextId ?? null,
          2,
          options
        )
        if (next) {
          record = next
        }
        return next
      })
  }
  const handler = createStructuredChatNamingHandler({
    getStore: () => store,
    getSettings: () => ({
      nativeChatAutoName: args.nativeChatAutoName ?? false,
      ...(args.nativeChatAutoName
        ? {
            sourceControlAi: {
              enabled: true,
              actions: { conversationName: { agentId: 'claude' as const } },
              agentId: 'claude' as const,
              selectedModelByAgent: {},
              selectedThinkingByModel: {},
              customAgentCommand: '',
              instructionsByOperation: {}
            }
          }
        : {})
    }),
    readFirstPrompt: args.readFirstPrompt ?? (async () => 'first only'),
    readJournalFirstPrompt: args.readJournalFirstPrompt ?? (async () => JOURNAL),
    workerTaskTitle: () => null,
    generate: async (_record, firstPrompt) => {
      prompts.push(firstPrompt)
      return args.generate ? args.generate(firstPrompt) : { name: 'Login retry on 429' }
    },
    onNamed: () => args.onNamed?.(),
    logger: { warn: () => {}, error: () => {} },
    wait: async () => {}
  })
  return {
    handler,
    writes,
    prompts,
    current: () => record,
    setRecord: (next: AgentSessionRecord) => {
      record = next
    }
  }
}

describe('createStructuredChatNamingHandler regenerate', () => {
  it('atomically replaces a typed title only after a generated name is ready', async () => {
    const run = harness({})
    expect(run.handler.regenerate('s1')).toBe(true)
    await vi.waitFor(() => {
      expect(run.current().conversationName).toBe('Login retry on 429')
    })
    expect(run.current().conversationNameSource).toBeUndefined()
    expect(run.writes).toEqual([])
  })

  it('keeps a typed title when naming returns nothing', async () => {
    const run = harness({ generate: async () => null })
    expect(run.handler.regenerate('s1')).toBe(true)
    await vi.waitFor(() => {
      expect(run.prompts).toEqual([JOURNAL])
    })
    expect(run.current().conversationName).toBe('My title')
    expect(run.current().conversationNameSource).toBe('user')
    expect(run.writes).toEqual([])
  })

  it('keeps a typed title when the journal has no prompt', async () => {
    let read = false
    const run = harness({
      readJournalFirstPrompt: async () => {
        read = true
        return ''
      }
    })
    expect(run.handler.regenerate('s1')).toBe(true)
    await vi.waitFor(() => {
      expect(read).toBe(true)
    })
    expect(run.prompts).toEqual([])
    expect(run.current().conversationName).toBe('My title')
    expect(run.current().conversationNameSource).toBe('user')
    expect(run.writes).toEqual([])
  })

  it('leaves a newer user rename intact when compare-and-set misses', async () => {
    let releaseGenerate: (value: { name: string }) => void = () => {}
    const generated = new Promise<{ name: string }>((resolve) => {
      releaseGenerate = resolve
    })
    let startedGenerate: () => void = () => {}
    const started = new Promise<void>((resolve) => {
      startedGenerate = resolve
    })
    const run = harness({
      generate: async () => {
        startedGenerate()
        return generated
      }
    })
    expect(run.handler.regenerate('s1')).toBe(true)
    await started
    run.setRecord({
      ...run.current(),
      conversationName: 'User title B',
      conversationNameSource: 'user'
    })
    releaseGenerate({ name: 'Login retry on 429' })
    await vi.waitFor(() => {
      expect(run.handler.activeSessionIds()).toEqual([])
    })
    expect(run.writes).toEqual([])
    expect(run.current().conversationName).toBe('User title B')
    expect(run.current().conversationNameSource).toBe('user')
  })

  it('keeps the journal rename when automatic naming starts during prepare', async () => {
    let releaseJournal: (prompt: string) => void = () => {}
    const journal = new Promise<string>((resolve) => {
      releaseJournal = resolve
    })
    let preparing: () => void = () => {}
    const started = new Promise<void>((resolve) => {
      preparing = resolve
    })
    const run = harness({
      nativeChatAutoName: true,
      readJournalFirstPrompt: () => {
        preparing()
        return journal
      },
      generate: async (prompt) => ({
        name: prompt.includes('Add retry') ? 'Login retry on 429' : 'From first'
      })
    })
    expect(run.handler.regenerate('s1')).toBe(true)
    await started
    const summary: AgentSessionStatusSummary = {
      sessionId: 's1',
      workspaceId: 'workspace-1',
      agent: 'claude',
      status: 'working',
      latestPrompt: 'first only',
      updatedAt: 0
    }
    run.handler(summary, { replay: false, firstInputSubmissionKey: 'submit-1' })
    releaseJournal(JOURNAL)
    await vi.waitFor(() => {
      expect(run.current().conversationName).toBe('Login retry on 429')
    })
    expect(run.prompts).toEqual([JOURNAL])
  })

  it('keeps a typed title intact without release or restore when compare-and-set throws', async () => {
    let failed = false
    const run = harness({
      compareAndSet: () => {
        failed = true
        throw new Error('journal write failed')
      }
    })
    expect(run.handler.regenerate('s1')).toBe(true)
    await vi.waitFor(() => {
      expect(failed).toBe(true)
    })
    expect(run.writes).toEqual([])
    expect(run.current().conversationName).toBe('My title')
    expect(run.current().conversationNameSource).toBe('user')
  })

  it('still renames after an automatic run that was already writing', async () => {
    let releaseAuto: (value: { name: string }) => void = () => {}
    const autoName = new Promise<{ name: string }>((resolve) => {
      releaseAuto = resolve
    })
    let autoStarted: () => void = () => {}
    const started = new Promise<void>((resolve) => {
      autoStarted = resolve
    })
    const run = harness({
      record: agentSessionRecordFixture({ sessionId: 's1' }),
      nativeChatAutoName: true,
      readFirstPrompt: async () => 'first only',
      generate: async (prompt) => {
        if (prompt === 'first only') {
          autoStarted()
          return autoName
        }
        return { name: prompt.includes('Add retry') ? 'Login retry on 429' : 'From first' }
      }
    })
    const summary: AgentSessionStatusSummary = {
      sessionId: 's1',
      workspaceId: 'workspace-1',
      agent: 'claude',
      status: 'working',
      latestPrompt: 'first only',
      updatedAt: 0
    }
    run.handler(summary, { replay: false, firstInputSubmissionKey: 'submit-1' })
    await started
    expect(run.handler.regenerate('s1')).toBe(true)
    releaseAuto({ name: 'From first' })
    await vi.waitFor(() => {
      expect(run.current().conversationName).toBe('Login retry on 429')
    })
  })

  it('skips a queued manual rename if the conversation context changed after prepare', async () => {
    let releaseAuto: (value: { name: string }) => void = () => {}
    const autoName = new Promise<{ name: string }>((resolve) => {
      releaseAuto = resolve
    })
    let autoStarted: () => void = () => {}
    const started = new Promise<void>((resolve) => {
      autoStarted = resolve
    })
    let journalReadDone: () => void = () => {}
    const journalDone = new Promise<void>((resolve) => {
      journalReadDone = resolve
    })
    let autoReleased = false
    let drainedAfterAuto: () => void = () => {}
    const drained = new Promise<void>((resolve) => {
      drainedAfterAuto = resolve
    })
    const run = harness({
      record: agentSessionRecordFixture({ sessionId: 's1' }),
      nativeChatAutoName: true,
      readFirstPrompt: async () => 'first only',
      readJournalFirstPrompt: async () => {
        journalReadDone()
        return JOURNAL
      },
      onNamed: () => {
        if (autoReleased) {
          drainedAfterAuto()
        }
      },
      generate: async (prompt) => {
        if (prompt === 'first only') {
          autoStarted()
          return autoName
        }
        return { name: 'Stale title from previous context' }
      }
    })
    const summary: AgentSessionStatusSummary = {
      sessionId: 's1',
      workspaceId: 'workspace-1',
      agent: 'claude',
      status: 'working',
      latestPrompt: 'first only',
      updatedAt: 0
    }
    run.handler(summary, { replay: false, firstInputSubmissionKey: 'submit-1' })
    await started
    expect(run.handler.regenerate('s1')).toBe(true)
    await journalDone
    await Promise.resolve()
    await Promise.resolve()
    run.setRecord({
      ...run.current(),
      conversationName: 'New context title',
      providerContextBoundary: {
        operationId: 'clear-op-2',
        afterFence: 10,
        clearedAt: 200
      }
    })
    autoReleased = true
    releaseAuto({ name: 'From first' })
    await drained
    expect(run.current().conversationName).toBe('New context title')
    expect(run.prompts).toEqual(['first only'])
  })

  it('skips a queued manual rename if the user saves a new title before the queue drains', async () => {
    let releaseAuto: (value: { name: string }) => void = () => {}
    const autoName = new Promise<{ name: string }>((resolve) => {
      releaseAuto = resolve
    })
    let autoStarted: () => void = () => {}
    const started = new Promise<void>((resolve) => {
      autoStarted = resolve
    })
    let journalReadDone: () => void = () => {}
    const journalDone = new Promise<void>((resolve) => {
      journalReadDone = resolve
    })
    let autoReleased = false
    let drainedAfterAuto: () => void = () => {}
    const drained = new Promise<void>((resolve) => {
      drainedAfterAuto = resolve
    })
    const run = harness({
      record: agentSessionRecordFixture({ sessionId: 's1' }),
      nativeChatAutoName: true,
      readFirstPrompt: async () => 'first only',
      readJournalFirstPrompt: async () => {
        journalReadDone()
        return JOURNAL
      },
      onNamed: () => {
        if (autoReleased) {
          drainedAfterAuto()
        }
      },
      generate: async (prompt) => {
        if (prompt === 'first only') {
          autoStarted()
          return autoName
        }
        return { name: 'Should not overwrite user title' }
      }
    })
    const summary: AgentSessionStatusSummary = {
      sessionId: 's1',
      workspaceId: 'workspace-1',
      agent: 'claude',
      status: 'working',
      latestPrompt: 'first only',
      updatedAt: 0
    }
    run.handler(summary, { replay: false, firstInputSubmissionKey: 'submit-1' })
    await started
    expect(run.handler.regenerate('s1')).toBe(true)
    await journalDone
    await Promise.resolve()
    await Promise.resolve()
    await run.handler.setUserName('s1', 'User typed while queued', 'rename')
    autoReleased = true
    releaseAuto({ name: 'From first' })
    await drained
    expect(run.current().conversationName).toBe('User typed while queued')
    expect(run.current().conversationNameSource).toBe('user')
    expect(run.prompts).toEqual(['first only'])
  })

  it('rejects a stale manual rename after an intervening A -> B -> A user edit', async () => {
    let releaseGenerate: (value: { name: string }) => void = () => {}
    const generated = new Promise<{ name: string }>((resolve) => {
      releaseGenerate = resolve
    })
    let startedGenerate: () => void = () => {}
    const started = new Promise<void>((resolve) => {
      startedGenerate = resolve
    })
    const run = harness({
      generate: async () => {
        startedGenerate()
        return generated
      }
    })
    expect(run.handler.regenerate('s1')).toBe(true)
    await started
    await run.handler.setUserName('s1', 'Temporary B', 'rename')
    await run.handler.setUserName('s1', 'My title', 'rename')
    releaseGenerate({ name: 'Stale generated title' })
    await vi.waitFor(() => {
      expect(run.handler.activeSessionIds()).toEqual([])
    })
    expect(run.current().conversationName).toBe('My title')
    expect(run.current().conversationNameSource).toBe('user')
  })

  it('publishes activeSessionIds from the live record when manual rename follows automatic naming', async () => {
    let releaseAuto: (value: { name: string }) => void = () => {}
    const autoName = new Promise<{ name: string }>((resolve) => {
      releaseAuto = resolve
    })
    let autoStarted: () => void = () => {}
    const started = new Promise<void>((resolve) => {
      autoStarted = resolve
    })
    let manualStarted: () => void = () => {}
    const manualRunning = new Promise<void>((resolve) => {
      manualStarted = resolve
    })
    let releaseManual: (value: { name: string }) => void = () => {}
    const manualName = new Promise<{ name: string }>((resolve) => {
      releaseManual = resolve
    })
    const run = harness({
      record: agentSessionRecordFixture({ sessionId: 's1' }),
      nativeChatAutoName: true,
      readFirstPrompt: async () => 'first only',
      generate: async (prompt) => {
        if (prompt === 'first only') {
          autoStarted()
          return autoName
        }
        manualStarted()
        return manualName
      }
    })
    const summary: AgentSessionStatusSummary = {
      sessionId: 's1',
      workspaceId: 'workspace-1',
      agent: 'claude',
      status: 'working',
      latestPrompt: 'first only',
      updatedAt: 0
    }
    run.handler(summary, { replay: false, firstInputSubmissionKey: 'submit-1' })
    await started
    expect(run.handler.regenerate('s1')).toBe(true)
    releaseAuto({ name: 'From first' })
    await manualRunning
    expect(run.handler.activeSessionIds()).toEqual(['s1'])
    releaseManual({ name: 'Login retry on 429' })
    await vi.waitFor(() => {
      expect(run.current().conversationName).toBe('Login retry on 429')
    })
    expect(run.handler.activeSessionIds()).toEqual([])
  })

  it('does not let a stale manual rename suppress automatic naming after /clear', async () => {
    let manualStarted: () => void = () => {}
    const manualRunning = new Promise<void>((resolve) => {
      manualStarted = resolve
    })
    let releaseManual: (value: { name: string }) => void = () => {}
    const manualName = new Promise<{ name: string }>((resolve) => {
      releaseManual = resolve
    })
    const run = harness({
      record: agentSessionRecordFixture({ sessionId: 's1', conversationName: 'Old title' }),
      nativeChatAutoName: true,
      readFirstPrompt: async () => 'fresh topic after clear',
      generate: async (prompt) => {
        if (prompt === JOURNAL) {
          manualStarted()
          return manualName
        }
        return { name: 'Fresh topic title' }
      }
    })
    expect(run.handler.regenerate('s1')).toBe(true)
    await manualRunning
    run.setRecord({
      ...agentSessionRecordFixture({ sessionId: 's1' }),
      providerContextBoundary: {
        operationId: 'clear-op-2',
        afterFence: 10,
        clearedAt: 200
      }
    })
    const summary: AgentSessionStatusSummary = {
      sessionId: 's1',
      workspaceId: 'workspace-1',
      agent: 'claude',
      status: 'working',
      latestPrompt: 'fresh topic after clear',
      updatedAt: 0
    }
    run.handler(summary, { replay: false, firstInputSubmissionKey: 'submit-2' })
    releaseManual({ name: 'Stale manual title' })
    await vi.waitFor(() => {
      expect(run.current().conversationName).toBe('Fresh topic title')
    })
  })

  it('rejects a queued generated write after two queued user edits A -> B -> A commit first', async () => {
    const generated = Promise.withResolvers<{ name: string }>()
    const started = Promise.withResolvers<void>()
    const userWritesGate = Promise.withResolvers<void>()
    const firstUserWriteWaiting = Promise.withResolvers<void>()
    const run = harness({
      beforeFirstUserWrite: () => {
        firstUserWriteWaiting.resolve()
        return userWritesGate.promise
      },
      generate: async () => {
        started.resolve()
        return generated.promise
      }
    })
    expect(run.handler.regenerate('s1')).toBe(true)
    await started.promise
    const editB = run.handler.setUserName('s1', 'Temporary B', 'rename')
    await firstUserWriteWaiting.promise
    const editA = run.handler.setUserName('s1', 'My title', 'rename')
    generated.resolve({ name: 'Stale generated title' })
    await Promise.resolve()
    await Promise.resolve()
    userWritesGate.resolve()
    await Promise.all([editB, editA])
    await vi.waitFor(() => {
      expect(run.handler.activeSessionIds()).toEqual([])
    })
    expect(run.current().conversationName).toBe('My title')
    expect(run.current().conversationNameSource).toBe('user')
  })

  it('checks expectedUserNameRevision inside AgentSessionRecordStore queued compare-and-set', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'chat-naming-rev-'))
    try {
      const now = Date.now()
      const sessionId = 'session-rev-1'
      const store = await openTestAgentSessionRecordStore(dir)
      await store.reserveOwner({
        sessionId,
        location: {
          executionHostId: 'local',
          wslDistro: null,
          workspaceId: 'workspace-1',
          workspaceKind: 'git-worktree'
        },
        provider: 'claude',
        accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/home/dev/.claude-work' },
        expectedFence: null,
        spawnToken: 'spawn-1',
        claimKeyId: 'key-1',
        handoffOperationId: null,
        probe: { outcome: 'indeterminate', reason: 'test' },
        operation: {
          callerKey: 'client-1',
          operationId: `${now}-00000000000000000000000000000001`,
          fingerprint: 'fp-1'
        },
        now
      })
      await store.setUserConversationName(sessionId, 'My title', 'rename')
      const capturedRevision = store.userNameRevision(sessionId)
      const editB = store.setUserConversationName(sessionId, 'Temporary B', 'rename')
      const editA = store.setUserConversationName(sessionId, 'My title', 'rename')
      const staleCas = store.compareAndSetConversationName(
        sessionId,
        'Stale AI title',
        'My title',
        null,
        {
          replaceUserSource: true,
          expectedUserNameRevision: capturedRevision
        }
      )
      const [, , staleResult] = await Promise.all([editB, editA, staleCas])
      expect(staleResult).toBeNull()
      expect(store.getRecord(sessionId)?.conversationName).toBe('My title')
      expect(store.getRecord(sessionId)?.conversationNameSource).toBe('user')

      const freshResult = await store.compareAndSetConversationName(
        sessionId,
        'Fresh AI title',
        'My title',
        null,
        {
          replaceUserSource: true,
          expectedUserNameRevision: store.userNameRevision(sessionId)
        }
      )
      expect(freshResult?.conversationName).toBe('Fresh AI title')
      expect(freshResult?.conversationNameSource).toBeUndefined()
    } finally {
      await closeTestAgentSessionDatabase(dir)
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('does not drop a manual AI Rename when an automatic name write lands during its journal read', async () => {
    const autoGenerate = Promise.withResolvers<{ name: string } | null>()
    const journalRead = Promise.withResolvers<string>()
    let generateCalls = 0
    const run = harness({
      record: agentSessionRecordFixture({ sessionId: 's1' }),
      nativeChatAutoName: true,
      readFirstPrompt: async () => 'Fix login',
      readJournalFirstPrompt: () => journalRead.promise,
      generate: async () => {
        generateCalls += 1
        if (generateCalls === 1) {
          return autoGenerate.promise
        }
        return { name: 'Manual Regenerated Title' }
      }
    })
    const summary: AgentSessionStatusSummary = {
      sessionId: 's1',
      workspaceId: 'workspace-1',
      agent: 'claude',
      status: 'working',
      latestPrompt: 'Fix login',
      updatedAt: 0
    }
    run.handler(summary, { replay: false, firstInputSubmissionKey: 'submit-1' })
    await vi.waitFor(() => expect(generateCalls).toBe(1))
    expect(run.current().conversationName).toBe('Fix login')

    expect(run.handler.regenerate('s1')).toBe(true)
    autoGenerate.resolve({ name: 'Automatic Generated Title' })
    await vi.waitFor(() => expect(run.current().conversationName).toBe('Automatic Generated Title'))

    journalRead.resolve(JOURNAL)
    await vi.waitFor(() => expect(run.current().conversationName).toBe('Manual Regenerated Title'))
    expect(generateCalls).toBe(2)
  })
})
