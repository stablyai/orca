import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionJournal } from '../agent-session-journal/store/journal-store'
import type { JournalWriterCommit } from '../agent-session-journal/writing/journal-writer-changes'
import { StructuredPromptSuggestionController } from './structured-prompt-suggestion-controller'

vi.mock('./prompt-suggestion-sidecar-runner', () => ({
  runSidecarPromptSuggestion: vi.fn()
}))

import { runSidecarPromptSuggestion } from './prompt-suggestion-sidecar-runner'

function makeRecord(sessionId: string, provider: string): AgentSessionRecord {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: controller reads only sessionId, provider, accountHome, and location.
  return {
    sessionId,
    provider,
    accountHome: { kind: 'legacy', variable: 'GEMINI_HOME', path: '/tmp/home' },
    location: { workspaceId: 'ws-1', executionHostId: 'local', wslDistro: null }
  } as unknown as AgentSessionRecord
}

function makeJournal(userText = 'fix the bug', assistantText = 'Fixed it.'): AgentSessionJournal {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: controller uses only journal.reads methods defined below.
  return {
    reads: {
      statusState: vi.fn(async () => ({ pendingPromptIds: [] })),
      runningTurn: vi.fn(async () => null),
      itemBody: vi.fn(async () => ({
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: userText }]
      })),
      threadGoalSource: vi.fn(async () => ({ goal: null })),
      continuationContext: vi.fn(async () => ({
        cursor: { epoch: 'e1', sequence: 2 },
        items: [
          {
            itemId: 'u1',
            revision: 1,
            sequence: 1,
            observedAt: 100,
            body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: userText }] }
          },
          {
            itemId: 'a1',
            revision: 1,
            sequence: 2,
            observedAt: 101,
            body: {
              kind: 'message',
              role: 'assistant',
              blocks: [{ type: 'text', text: assistantText }]
            }
          }
        ],
        submissions: [],
        continued: [],
        truncated: false
      }))
    }
  } as unknown as AgentSessionJournal
}

function turnCommit(
  turnId: string,
  state: 'running' | 'completed',
  extra?: { userItemId?: string; steered?: boolean }
): JournalWriterCommit {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: readCommittedRootTurnEdge reads only publication.items.
  return {
    publication: {
      items: [
        {
          itemId: `turn-${turnId}`,
          revision: 1,
          sequence: 3,
          observedAt: 200,
          body: {
            kind: 'turn',
            turnId,
            state,
            ...(extra && 'userItemId' in extra
              ? { userItemId: extra.userItemId }
              : { userItemId: 'u1' }),
            ...(extra?.steered ? { steered: true } : {})
          }
        }
      ]
    }
  } as unknown as JournalWriterCommit
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve()
  }
}

describe('StructuredPromptSuggestionController', () => {
  beforeEach(() => {
    vi.mocked(runSidecarPromptSuggestion).mockReset()
  })

  it('skips when disabled and never runs sidecar predictions for native Claude or Codex', async () => {
    const runPredictor = vi.mocked(runSidecarPromptSuggestion).mockResolvedValue('run tests')
    const publish = vi.fn()
    let enabled = false
    const controller = new StructuredPromptSuggestionController({
      isEnabled: () => enabled,
      getSettings: () => ({}),
      getRecord: (id) =>
        makeRecord(id, id === 's-claude' ? 'claude' : id === 's-codex' ? 'codex' : 'antigravity'),
      resolveWorkspacePath: async () => '/tmp/ws',
      hasChildWorkOpen: () => false,
      publishPromptSuggestion: publish
    })

    controller.observeCommit('s-acp', makeJournal(), turnCommit('t0', 'running'))
    controller.observeCommit('s-acp', makeJournal(), turnCommit('t0', 'completed'))
    controller.interestChanged('s-acp-open', true)
    controller.observeCommit('s-acp-open', makeJournal(), turnCommit('t0-open', 'completed'))
    await flushMicrotasks()
    expect(runPredictor).not.toHaveBeenCalled()
    expect(publish).not.toHaveBeenCalled()

    enabled = true
    controller.interestChanged('s-claude', true)
    controller.interestChanged('s-codex', true)
    controller.observeCommit('s-claude', makeJournal(), turnCommit('t1', 'completed'))
    controller.observeCommit('s-codex', makeJournal(), turnCommit('t2', 'completed'))
    await flushMicrotasks()

    expect(runPredictor).not.toHaveBeenCalled()
    expect(publish).not.toHaveBeenCalled()
  })

  it('preserves full turn metadata across unread deferral so steered or userless turns stay ineligible', async () => {
    const runPredictor = vi.mocked(runSidecarPromptSuggestion).mockResolvedValue('should not run')
    const controller = new StructuredPromptSuggestionController({
      isEnabled: () => true,
      getSettings: () => ({}),
      getRecord: (id) => makeRecord(id, 'antigravity'),
      resolveWorkspacePath: async () => '/tmp/ws',
      hasChildWorkOpen: () => false,
      publishPromptSuggestion: vi.fn()
    })

    const journal = makeJournal()
    controller.observeCommit('s-steered', journal, turnCommit('t1', 'completed', { steered: true }))
    controller.interestChanged('s-steered', true)

    controller.observeCommit(
      's-no-user',
      journal,
      turnCommit('t2', 'completed', { userItemId: undefined })
    )
    controller.interestChanged('s-no-user', true)
    await flushMicrotasks()

    expect(runPredictor).not.toHaveBeenCalled()
  })

  it('aborts unheard samples on reader close, deduplicates per turn, and cancels stale runs on new turns', async () => {
    const pending: {
      signal?: AbortSignal
      resolve: (value: string | null) => void
    }[] = []
    vi.mocked(runSidecarPromptSuggestion).mockImplementation(
      ({ signal }: { signal?: AbortSignal }) =>
        new Promise<string | null>((resolve) => {
          pending.push({ signal, resolve })
        })
    )
    const publish = vi.fn()
    const controller = new StructuredPromptSuggestionController({
      isEnabled: () => true,
      getSettings: () => ({}),
      getRecord: (id) => makeRecord(id, 'antigravity'),
      resolveWorkspacePath: async () => '/tmp/ws',
      hasChildWorkOpen: () => false,
      publishPromptSuggestion: publish
    })

    const journal = makeJournal()
    controller.observeCommit('s1', journal, turnCommit('t1', 'completed'))
    await flushMicrotasks()
    expect(pending).toHaveLength(0)

    controller.interestChanged('s1', true)
    await vi.waitFor(() => expect(pending).toHaveLength(1))

    // Closing the reader aborts the in-flight sample immediately and restores unread deferral.
    controller.interestChanged('s1', false)
    expect(pending[0].signal?.aborted).toBe(true)
    pending.shift()?.resolve('dropped while closed')
    await flushMicrotasks()
    expect(publish).not.toHaveBeenCalled()

    // Re-opening resamples t1; duplicate completed commit for t1 must not re-trigger.
    controller.interestChanged('s1', true)
    await vi.waitFor(() => expect(pending).toHaveLength(1))
    controller.observeCommit('s1', journal, turnCommit('t1', 'completed'))
    await flushMicrotasks()
    expect(pending).toHaveLength(1)

    // Starting t2 cancels t1, clears the composer, and drops late t1 output.
    controller.observeCommit('s1', journal, turnCommit('t2', 'running'))
    expect(publish).toHaveBeenCalledWith('s1', null)
    expect(pending[0].signal?.aborted).toBe(true)
    pending.shift()?.resolve('stale suggestion')
    await flushMicrotasks()
    expect(publish).toHaveBeenCalledTimes(1)

    // Completing t2 publishes the fresh suggestion.
    controller.observeCommit('s1', journal, turnCommit('t2', 'completed'))
    await vi.waitFor(() => expect(pending).toHaveLength(1))
    pending.shift()?.resolve('run the tests')
    await vi.waitFor(() =>
      expect(publish).toHaveBeenLastCalledWith('s1', {
        id: 'sidecar:t2',
        text: 'run the tests'
      })
    )
  })

  it('clears retained suggestions on forget or opt-in withdrawal while preserving reader interest across handle eviction', async () => {
    const runPredictor = vi.mocked(runSidecarPromptSuggestion).mockResolvedValue('next step')
    const publish = vi.fn()
    let enabled = true
    const settingsListeners = new Set<() => void>()
    const controller = new StructuredPromptSuggestionController({
      isEnabled: () => enabled,
      getSettings: () => ({}),
      onSettingsChanged: (listener) => {
        settingsListeners.add(listener)
        return () => {
          settingsListeners.delete(listener)
        }
      },
      getRecord: (id) => makeRecord(id, 'antigravity'),
      resolveWorkspacePath: async () => '/tmp/ws',
      hasChildWorkOpen: () => false,
      publishPromptSuggestion: publish
    })

    const journal = makeJournal()
    controller.interestChanged('s1', true)
    controller.observeCommit('s1', journal, turnCommit('t1', 'completed'))
    await vi.waitFor(() =>
      expect(publish).toHaveBeenLastCalledWith('s1', { id: 'sidecar:t1', text: 'next step' })
    )

    // Forgetting the evicted handle clears the published suggestion but keeps reader interest.
    controller.forget('s1')
    expect(publish).toHaveBeenLastCalledWith('s1', null)

    // After reopen, a new completed turn still samples without a fresh interestChanged(true).
    controller.observeCommit('s1', journal, turnCommit('t2', 'completed'))
    await vi.waitFor(() =>
      expect(publish).toHaveBeenLastCalledWith('s1', { id: 'sidecar:t2', text: 'next step' })
    )

    // Disabling the opt-in clears the retained published suggestion immediately.
    enabled = false
    for (const listener of settingsListeners) {
      listener()
    }
    expect(publish).toHaveBeenLastCalledWith('s1', null)
    expect(runPredictor).toHaveBeenCalledTimes(2)
  })
})
