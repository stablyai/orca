// The host stamps when a teammate's own tab list last gained or lost a tab, on their partition only.
import { afterEach, expect, it, vi } from 'vitest'
import { physicalReload } from '../../runtime/agent-session/lifecycle/structured-agent-session-tab-authority.test-support'
import { chatTabCommandsSettled } from '../../runtime/terminal/layout/session-layout-apply.test-fixture'
import { TEAMMATE_HOMES_SESSION_PARTITION } from '../../../shared/workspace-session/teammate-homes-session-partition'
import { hostWorktreeTarget } from '../../../shared/worktree/host-qualified-identity'
import { personWorkspaceKey } from '../../../shared/workspace/identity/person-workspace-key'
import { withTeammateTabListChangedAt } from '../../persistence/loading-store/workspace-sessions/teammate-tab-list-stamp'
import { setRuntimeBrowserCommandsFactory } from '../../runtime/browser/installation/runtime-browser-commands-factory'
import {
  hostPagesOnTheCallersComputer,
  openPage,
  servePagesHeadless
} from './teammate-browser-pages.test-support'
import { ownerWindowProbe } from './owner-window-probe.test-support'
import { B, C, O, rig, settleTeammateRig, TEAMMATE } from './teammate-tabs.test-support'

afterEach(async () => {
  vi.restoreAllMocks()
  setRuntimeBrowserCommandsFactory(null)
  await settleTeammateRig()
})

it('bumps a teammate’s list time on a close, keeps it across a restart, and never stamps the owner’s', async () => {
  const r = await rig()
  await r.reveal('owner-desk', O)
  const probe = ownerWindowProbe(r.runtime, r.profile, r.workspace)
  const owner = await probe.ownerState()
  const stampOf = (profile = r.profile) =>
    profile.getWorkspaceSession(TEAMMATE_HOMES_SESSION_PARTITION).tabListChangedAtByWorktree?.[
      r.listOf()
    ]

  vi.spyOn(Date, 'now').mockReturnValue(1_000)
  await r.reveal('mate-desk', B)
  await r.reveal('mate-desk', C)
  await chatTabCommandsSettled()
  expect(stampOf()).toBe(1_000)

  vi.spyOn(Date, 'now').mockReturnValue(2_000)
  await r.closeMine(B)
  await chatTabCommandsSettled()
  expect(r.mineSaved()).toEqual([C])
  expect(stampOf()).toBe(2_000)
  // The owner's watched read of Mate's list carries it; the owner's own list does not.
  const watched = await r.list('owner-desk', undefined, { accountId: TEAMMATE.accountId })
  expect(watched.tabListChangedAt).toBe(2_000)
  expect((await r.list('owner-desk')).tabListChangedAt).toBeUndefined()

  expect(await probe.ownerState()).toBe(owner)
  probe.close()
  expect(r.profile.getWorkspaceSession().tabListChangedAtByWorktree).toBeUndefined()

  // Closing the teammate's last tab empties their saved tab maps and must bump, not delete, the stamp.
  vi.spyOn(Date, 'now').mockReturnValue(4_000)
  await r.closeMine(C)
  await chatTabCommandsSettled()
  expect(r.mineSaved()).toEqual([])
  expect(stampOf()).toBe(4_000)
  expect(
    (await r.list('owner-desk', undefined, { accountId: TEAMMATE.accountId })).tabListChangedAt
  ).toBe(4_000)

  vi.restoreAllMocks()
  const fresh = await rig({ opened: await physicalReload(r) })
  expect(stampOf(fresh.profile)).toBe(4_000)

  // Real workspace removal clears the stamp (even when removing a non-empty list) without re-stamping it.
  await fresh.reveal('mate-desk', B)
  await chatTabCommandsSettled()
  fresh.profile.removeWorkspaceSessionStateForWorktree(
    hostWorktreeTarget({ id: fresh.listOf(), hostId: 'local' })
  )
  expect(stampOf(fresh.profile)).toBeUndefined()
})

it('bumps a teammate’s list time when they open a page, which only their page rows record', async () => {
  servePagesHeadless()
  const r = await rig()
  hostPagesOnTheCallersComputer(r)
  const stampOf = () =>
    r.profile.getWorkspaceSession(TEAMMATE_HOMES_SESSION_PARTITION).tabListChangedAtByWorktree?.[
      r.listOf()
    ]
  vi.spyOn(Date, 'now').mockReturnValue(1_000)
  await r.reveal('mate-desk', C)
  await chatTabCommandsSettled()
  expect(stampOf()).toBe(1_000)

  vi.spyOn(Date, 'now').mockReturnValue(3_000)
  await openPage(r, 'mate-desk')
  await chatTabCommandsSettled()
  // Precondition: the page is saved as their page row.
  expect(
    r.profile.getWorkspaceSession(TEAMMATE_HOMES_SESSION_PARTITION)
      .clientHostedBrowserPagesByWorktree?.[r.listOf()]
  ).toHaveLength(1)
  expect(stampOf()).toBe(3_000)
})

it('reads a list saved before the stamp existed by its newest tab, and leaves other frames alone', () => {
  const key = personWorkspaceKey({
    folderWorkspaceId: 'home',
    botId: 'bot-1',
    accountId: 'usr_mate'
  })
  const saved = { unifiedTabs: { [key]: [{ createdAt: 5 }, { createdAt: 9 }] } }
  expect(withTeammateTabListChangedAt({ worktree: key }, saved)).toEqual({
    worktree: key,
    tabListChangedAt: 9
  })
  const owner = { worktree: 'repo::/home' }
  expect(withTeammateTabListChangedAt(owner, saved)).toBe(owner)
})
