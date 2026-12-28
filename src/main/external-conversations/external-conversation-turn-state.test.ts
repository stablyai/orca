import { describe, expect, it, vi } from 'vitest'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { chatPaneKey } from './external-conversation-chat'
import type { LinkedConversation } from './external-conversation-links'
import { chatTurnFor } from './external-conversation-turn-state'
import { ConversationWorkers } from './external-conversation-workers'

const opener = (typedBy?: unknown) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a journal row with only the fields the reader reads.
  ({
    itemId: 'u1',
    revision: 1,
    sequence: 1,
    observedAt: 1,
    body: {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: 'post it' }],
      ...(typedBy ? { typedBy } : {})
    }
  }) as AgentJournalRenderItem

// A thread the owner's conversation follows, its turn opened in Orca.
const endedOwnerTurn = (typedBy?: unknown) =>
  chatTurnFor('local', 'owner')({ opener: opener(typedBy), stamps: [] }).turnFor

describe('whom an ended Orca-opened turn of the owner’s thread acts for', () => {
  it('is the owner’s for the owner’s own input', () => {
    expect(endedOwnerTurn({ by: 'host' })).toBe('owner')
    expect(endedOwnerTurn({ by: 'device', deviceId: 'd1', accountId: 'a1', own: true })).toBe(
      'owner'
    )
    expect(endedOwnerTurn({ by: 'agent' })).toBe('owner')
    expect(endedOwnerTurn()).toBe('owner')
  })

  it('is someone else’s when a device Orca can’t place as the owner opened it', () => {
    expect(endedOwnerTurn({ by: 'device', deviceId: 'd2', accountId: 'a2', own: false })).toBe(
      'someone_else'
    )
    expect(endedOwnerTurn({ by: 'device', deviceId: 'd3', accountId: 'a3' })).toBe('someone_else')
    expect(endedOwnerTurn({ by: 'device', deviceId: 'd4' })).toBe('someone_else')
    expect(endedOwnerTurn({ by: 'agent', deviceId: 'd5' })).toBe('someone_else')
    // Or steered into it, as the ended turn's reader found.
    expect(
      chatTurnFor(
        'local',
        'owner'
      )({
        opener: opener({ by: 'host' }),
        stamps: [],
        typedByAnother: true
      }).turnFor
    ).toBe('someone_else')
  })
})

describe('ConversationWorkers scoped pending activity and unverified retry', () => {
  const linkedOf = (sessionId: string): LinkedConversation => ({
    workspace: { worktreeId: 'folder:fw-1', sshHostId: null },
    link: {
      source: 'slack',
      externalId: `T1:C1:${sessionId}`,
      sessionId,
      paneKey: chatPaneKey(sessionId),
      agent: 'codex',
      bot: { kind: 'bot', botId: 'bot-1' },
      createdAt: 1_000
    }
  })

  it('tracks in-flight reads per pane without blocking unrelated panes, and retries zero-count workersUnverified panes', async () => {
    vi.useFakeTimers()
    try {
      const paneA = chatPaneKey('sess-a')
      const paneB = chatPaneKey('sess-b')
      const links = new Map([
        [paneA, linkedOf('sess-a')],
        [paneB, linkedOf('sess-b')]
      ])
      const firstReadEntered = Promise.withResolvers<void>()
      const firstReadRelease = Promise.withResolvers<void>()
      let attempt = 0
      const workers = new ConversationWorkers({
        now: () => Date.now(),
        setTimer: (fn, ms) => {
          const id = setTimeout(fn, ms)
          return { cancel: () => clearTimeout(id) }
        },
        linkedFor: (paneKey) => links.get(paneKey) ?? null,
        emit: () => {},
        workerActivities: async (requested) => {
          attempt += 1
          if (attempt === 1) {
            firstReadEntered.resolve()
            await firstReadRelease.promise
            return new Map(requested.map((link) => [link.sessionId, 'unread' as const]))
          }
          return new Map(
            requested.map((link) => [
              link.sessionId,
              { activity: 'none' as const, open: 0, active: 0, tasks: 0 }
            ])
          )
        }
      })

      const firstCheck = workers.check(paneA, 'watch')
      await firstReadEntered.promise
      // While paneA's worker read is in flight, paneA is pending and unrelated paneB is not.
      expect(workers.hasPendingActivity(paneA)).toBe(true)
      expect(workers.hasPendingActivity(paneB)).toBe(false)

      // Unreadable first read leaves paneA unverified with a scheduled poll refresh.
      firstReadRelease.resolve()
      await firstCheck
      expect(workers.hasPendingActivity(paneA)).toBe(true)
      expect(workers.hasPendingActivity(paneB)).toBe(false)

      // Advancing the fake poll timer refreshes paneA and clears workersUnverified deterministically.
      await vi.advanceTimersByTimeAsync(10_000)
      expect(attempt).toBe(2)
      expect(workers.hasPendingActivity(paneA)).toBe(false)
      workers.clear()
    } finally {
      vi.useRealTimers()
    }
  })
})
