import { expect, it } from 'vitest'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { ConversationWorkers } from './external-conversation-workers'
import { workerReadingOf } from './external-conversation-worker-watches'

it.each([100, 1_000])(
  'refreshes %s indexed deadlines and settles them without extra timers',
  async (count) => {
    const links = new Map(
      Array.from({ length: count }, (_, i) => {
        const sessionId = String(i)
        const link: ExternalConversationLink = {
          source: 'slack',
          externalId: sessionId,
          paneKey: sessionId,
          sessionId,
          agent: 'codex',
          createdAt: 0
        }
        return [
          sessionId,
          { link, workspace: { worktreeId: 'workspace', sshHostId: null } }
        ] as const
      })
    )
    let timerArms = 0
    let offset = 0
    let live = true
    const workers = new ConversationWorkers({
      now: () => 0,
      setTimer: () => {
        timerArms++
        return { cancel: () => {} }
      },
      linkedFor: (pane) => links.get(pane) ?? null,
      workerActivities: async (batch) =>
        new Map(
          batch.map(({ sessionId }) => [
            sessionId,
            live
              ? workerReadingOf([
                  {
                    state: 'working',
                    activity: 'working',
                    pendingQuestion: false,
                    statusExpiresAt: 1_000 + offset + Number(sessionId)
                  }
                ])
              : workerReadingOf([])
          ])
        ),
      emit: () => {}
    })
    const readAll = () =>
      Promise.all([...links.keys()].map((pane) => workers.check(pane, 'turn-ended')))
    await readAll()
    expect(timerArms).toBe(2)
    offset = count
    await readAll()
    expect(timerArms).toBe(3)
    live = false
    await readAll()
    expect(timerArms).toBe(3)
    expect([...links.keys()].every((pane) => workers.runningOf(pane) === false)).toBe(true)
    workers.clear()
  }
)
