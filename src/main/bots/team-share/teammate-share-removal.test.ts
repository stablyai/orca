// A teammate's own workspace in a shared agent's Home lives as long as their share: removing it ends
// their terminals and pages and drops their list and saved row, and leaves the owner's as they were.
import { afterEach, expect, it } from 'vitest'
import { chatTabCommandsSettled } from '../../runtime/terminal/layout/session-layout-apply.test-fixture'
import { getRuntimeBrowserPageRegistry } from '../../runtime/browser/client-pages/runtime-browser-page-registry'
import { setRuntimeBrowserCommandsFactory } from '../../runtime/browser/installation/runtime-browser-commands-factory'
import { personWorkspaceKey } from '../../../shared/workspace/identity/person-workspace-key'
import { TEAMMATE_HOMES_SESSION_PARTITION } from '../../../shared/workspace-session/teammate-homes-session-partition'
import { rig, settleTeammateRig, TEAMMATE } from './teammate-tabs.test-support'
import { openTerminal, startTerminalsOnTheHost } from './teammate-terminals.test-support'
import {
  hostPagesOnTheCallersComputer,
  openPage,
  ownersSide,
  servePagesHeadless
} from './teammate-browser-pages.test-support'
import { ownerWindowProbe } from './owner-window-probe.test-support'

afterEach(async () => {
  setRuntimeBrowserCommandsFactory(null)
  await settleTeammateRig()
})

it('ends a removed teammate’s terminals and pages and drops their own workspace, owner untouched', async () => {
  servePagesHeadless()
  const r = await rig()
  hostPagesOnTheCallersComputer(r)
  startTerminalsOnTheHost(r)
  const K = personWorkspaceKey({
    folderWorkspaceId: r.workspace.slice('folder:'.length),
    ...TEAMMATE
  })
  const pages = getRuntimeBrowserPageRegistry(r.runtime)
  const ownersTerminal = await openTerminal(r, 'owner-desk')
  const terminal = await openTerminal(r, 'mate-desk')
  const page = await openPage(r, 'mate-desk')
  await chatTabCommandsSettled()
  const saved = () => r.runtime['store']?.getWorkspaceSession?.(TEAMMATE_HOMES_SESSION_PARTITION)
  // Live and saved before: the removal has something to end.
  expect(r.runtime['ptysById'].get(terminal.ptyId)?.connected).toBe(true)
  expect(pages.getPage(page)?.workspaceId).toBe(K)
  expect(r.runtime['mobileSessionTabsByWorktree'].get(K)?.tabs).toHaveLength(2)
  expect(saved()?.unifiedTabs?.[K]).toHaveLength(1)
  const before = await ownersSide(r)
  const probe = ownerWindowProbe(r.runtime, r.profile, r.workspace, {
    ownerPtyIds: [ownersTerminal.ptyId]
  })
  const ownerBefore = await probe.ownerState()
  try {
    await r.call('owner-desk', 'bots.teamShares.remove', {
      botId: TEAMMATE.botId,
      shareId: `share-${TEAMMATE.accountId}`
    })
    await chatTabCommandsSettled()

    expect(r.runtime['ptysById'].get(terminal.ptyId)?.connected ?? false).toBe(false)
    expect(pages.getPage(page)).toBeUndefined()
    expect(r.runtime['mobileSessionTabsByWorktree'].get(K)).toBeUndefined()
    expect(saved()?.unifiedTabs?.[K] ?? []).toEqual([])
    expect(saved()?.tabsByWorktree?.[K] ?? []).toEqual([])
    // The owner's terminal runs on, and nothing of the owner's moved.
    expect(r.runtime['ptysById'].get(ownersTerminal.ptyId)?.connected).toBe(true)
    expect(await ownersSide(r)).toBe(before)
    expect(await probe.ownerState()).toBe(ownerBefore)
  } finally {
    probe.close()
  }
})
