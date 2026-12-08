import { describe, expect, it, vi } from 'vitest'
import {
  applyCompareAndSetAgentSessionRecordName,
  setAgentSessionRecordUserName,
  type CompareAndSetConversationNameOptions
} from '../runtime/agent-session/records/agent-session-record-conversation-name'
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
  compareAndSet?: (
    record: AgentSessionRecord,
    name: string | null,
    expected: string | null
  ) => AgentSessionRecord | null
}) {
  let record = args.record ?? namedRecord()
  const writes: ('rename' | 'legacy-alias' | 'release')[] = []
  const prompts: string[] = []
  const store = {
    getRecord: () => record,
    setUserConversationName: async (
      _id: string,
      name: string,
      write: 'rename' | 'legacy-alias' | 'release'
    ) => {
      writes.push(write)
      const result = setAgentSessionRecordUserName(record, name, write, 1)
      record = result.record
      return result
    },
    compareAndSetConversationName: async (
      _id: string,
      name: string | null,
      expected?: string | null,
      contextId?: string | null,
      options?: CompareAndSetConversationNameOptions
    ) => {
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
    }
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
    onNamed: () => {},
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
    const run = harness({
      record: agentSessionRecordFixture({ sessionId: 's1' }),
      nativeChatAutoName: true,
      readFirstPrompt: async () => 'first only',
      readJournalFirstPrompt: async () => {
        journalReadDone()
        return JOURNAL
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
    releaseAuto({ name: 'From first' })
    await vi.waitFor(() => {
      expect(run.handler.activeSessionIds()).toEqual([])
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(run.current().conversationName).toBe('New context title')
    expect(run.prompts).toEqual(['first only'])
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
})
