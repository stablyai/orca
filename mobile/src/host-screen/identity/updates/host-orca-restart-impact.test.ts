import { describe, expect, it } from 'vitest'
import { restartImpactShown } from './host-orca-restart-impact'

const ready = (ids: { chats?: string[]; ptys?: string[]; ssh?: string[] }) =>
  ({
    state: 'ready',
    impact: {
      chats: (ids.chats ?? []).map((sessionId) => ({
        sessionId,
        agent: null,
        worktreeId: null,
        title: null
      })),
      terminalPtyIds: ids.ptys ?? [],
      plainSshTerminals: (ids.ssh ?? []).map((targetId) => ({ targetId, label: null }))
    }
  }) as const

describe('restartImpactShown', () => {
  it('accepts the restart only when everything that would stop was on the confirm', () => {
    const shown = ready({ chats: ['c1'], ssh: ['prod'] })
    expect(restartImpactShown(shown, ready({ chats: ['c1'] }))).toBe(true)
    expect(restartImpactShown(shown, ready({ chats: ['c1'], ssh: ['prod'] }))).toBe(true)
    // A plain SSH terminal opened after the confirm was read must be shown before restarting.
    expect(restartImpactShown(shown, ready({ chats: ['c1'], ssh: ['prod', 'staging'] }))).toBe(
      false
    )
    expect(restartImpactShown(ready({}), ready({ ptys: ['p1'] }))).toBe(false)
    // In-process terminals are shown as a count, so one swapped for another is still what was shown.
    expect(restartImpactShown(ready({ ptys: ['p1'] }), ready({ ptys: ['p2'] }))).toBe(true)
    // A host that stopped answering can't be confirmed against a list it gave earlier.
    expect(restartImpactShown(shown, { state: 'unknown' })).toBe(false)
    expect(restartImpactShown({ state: 'unknown' }, ready({ ssh: ['prod'] }))).toBe(true)
    expect(restartImpactShown(null, ready({}))).toBe(false)
  })
})
