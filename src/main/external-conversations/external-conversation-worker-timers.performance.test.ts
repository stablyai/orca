import { expect, it } from 'vitest'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { ConversationWorkers } from './external-conversation-workers'

// PR #56279: settling the minimum repeatedly used to arm another timer for every conversation.
it.each([100, 1_000])(
  'settles %s staggered deadlines without replacing timers mid-batch',
  async (count) => {
    const links = new Map(
      Array.from({ length: count }, (_, i) => {
        const sessionId = String(i)
        const paneKey = `chat:${sessionId}`
        const link: ExternalConversationLink = {
          source: 'slack',
          externalId: sessionId,
          paneKey,
          sessionId,
          agent: 'codex',
          createdAt: 0
        }
        return [paneKey, { link, workspace: { worktreeId: 'workspace', sshHostId: null } }] as const
      })
    )
    let timerArms = 0
    let running = true
    let offset = 0
    const tracker = new ConversationWorkers({
      now: () => 0,
      setTimer: () => {
        timerArms++
        return { cancel: () => {} }
      },
      linkedFor: (paneKey) => links.get(paneKey) ?? null,
      workerActivities: async (batch) =>
        new Map(
          batch.map(({ sessionId }) => [
            sessionId,
            running
              ? {
                  activity: 'working',
                  watch: {
                    needsRemotePoll: false,
                    paneKeys: new Set(),
                    ptyIds: new Set(),
                    chatSessionIds: new Set(),
                    remoteHostIds: new Set(),
                    statusExpiresAt: 1_000 + Number(sessionId) + offset
                  }
                }
              : 'none'
          ])
        ),
      emit: () => {}
    })
    const update = () => Promise.all([...links.keys()].map((pane) => tracker.check(pane, 'event')))
    await update()
    expect(timerArms).toBe(2)
    offset = count
    await update()
    expect(timerArms).toBe(3)
    running = false
    await update()
    expect(timerArms).toBe(3)
    expect([...links.keys()].every((pane) => tracker.runningOf(pane) === false)).toBe(true)
    tracker.clear()
  }
)
