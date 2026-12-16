// With no desktop window, the owner's Mark as unread lands in the host's own marks (headless orcad).
// Through the real dispatcher, runtime and profile store.
import { afterEach, expect, it, vi } from 'vitest'
import { rig, settleTeammateRig } from '../../../../bots/team-share/teammate-tabs.test-support'

afterEach(settleTeammateRig)

const PANE = 'tab-1:leaf-1'
const LATER = 'tab-2:leaf-1'

it('drops the read cutoff and holds the current turn, keeping a read newer than the request', async () => {
  const r = await rig()
  await r.call('owner-phone', 'agentActivity.mark', {
    patch: { acknowledgedAgentsByPaneKey: { [PANE]: 1000, [LATER]: 1000 } }
  })
  vi.spyOn(r.runtime, 'readAgentStatusOfPanes').mockReturnValue([
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields the turn reads.
    { paneKey: PANE, state: 'working', stateStartedAt: 1500 } as never
  ])
  // Another client reads LATER while the request waits on a window that never answers.
  let readAt = 0
  vi.spyOn(r.runtime, 'applyAgentPaneActivity').mockImplementation(async () => {
    await new Promise((resolve) => setTimeout(resolve, 5))
    readAt = Date.now()
    await r.call('owner-desk', 'agentActivity.mark', {
      patch: { acknowledgedAgentsByPaneKey: { [LATER]: readAt } }
    })
    throw new Error('agent_activity_needs_desktop_window')
  })

  await r.call('owner-phone', 'agentActivity.setRead', { paneKeys: [PANE, LATER], read: false })

  const ui = r.profile.getUI()
  expect(ui.acknowledgedAgentsByPaneKey).toEqual({ [LATER]: readAt })
  expect(ui.manuallyUnreadTurnsByPaneKey).toEqual({ [PANE]: 1500 })
})
