// A teammate's own workspace beside the owner's open window: its tab acts run headless, as on a
// paired server, and the window guard keeps every relay about it from the owner. Real runtime and store.
import { afterEach, expect, it } from 'vitest'
import { personWorkspaceKey } from '../../../shared/workspace/identity/person-workspace-key'
import { TEAMMATE_HOMES_SESSION_PARTITION as TEAM } from '../../../shared/workspace-session/teammate-homes-session-partition'
import { getDefaultWorkspaceSession } from '../../../shared/orca-profiles/constants'
import { getRuntimeDesktopSurface } from '../../runtime/construction/runtime-desktop-surface'
import { ownerWindowProbe } from './owner-window-probe.test-support'
import { rig, settleTeammateRig, TEAMMATE } from './teammate-tabs.test-support'

afterEach(settleTeammateRig)

const FILE = '/home/notes.md'
const LEAF = '0f8fad5b-d9cb-469f-a165-70867728950e'

const terminalTab = (id: string, worktreeId: string, sortOrder: number) => ({
  id,
  ptyId: null,
  worktreeId,
  title: `Terminal ${sortOrder + 1}`,
  customTitle: null,
  color: null,
  sortOrder,
  createdAt: sortOrder + 1
})

/** The owner's window open on the host, and a teammate's workspace holding two saved terminals. */
async function besideOwnerWindow() {
  const r = await rig({ home: 'other' })
  const K = personWorkspaceKey({ folderWorkspaceId: r.home.slice('folder:'.length), ...TEAMMATE })
  const LEAF_A = '0f8fad5b-d9cb-469f-a165-708677289501'
  const LEAF_B = LEAF
  r.profile.setWorkspaceSession(
    {
      ...getDefaultWorkspaceSession(),
      tabsByWorktree: { [K]: [terminalTab('tab-a', K, 0), terminalTab('tab-b', K, 1)] },
      terminalLayoutsByTabId: {
        'tab-a': {
          root: { type: 'leaf', leafId: LEAF_A },
          activeLeafId: LEAF_A,
          expandedLeafId: null
        },
        'tab-b': {
          root: { type: 'leaf', leafId: LEAF_B },
          activeLeafId: LEAF_B,
          expandedLeafId: null
        }
      },
      openFilesByWorktree: {
        [K]: [{ filePath: FILE, relativePath: 'notes.md', worktreeId: K, language: 'markdown' }]
      },
      unifiedTabs: {
        [K]: [
          {
            id: 'tab-a',
            entityId: 'tab-a',
            groupId: 'g-1',
            worktreeId: K,
            contentType: 'terminal',
            label: 'Terminal 1',
            customLabel: null,
            color: null,
            sortOrder: 0,
            createdAt: 1
          },
          {
            id: 'tab-b',
            entityId: 'tab-b',
            groupId: 'g-1',
            worktreeId: K,
            contentType: 'terminal',
            label: 'Terminal 2',
            customLabel: null,
            color: null,
            sortOrder: 1,
            createdAt: 2
          },
          {
            id: FILE,
            entityId: FILE,
            groupId: 'g-1',
            worktreeId: K,
            contentType: 'editor',
            label: 'notes.md',
            customLabel: null,
            color: null,
            sortOrder: 2,
            createdAt: 3
          }
        ]
      },
      tabGroups: {
        [K]: [
          { id: 'g-1', worktreeId: K, activeTabId: 'tab-a', tabOrder: ['tab-a', 'tab-b', FILE] }
        ]
      },
      tabGroupLayouts: { [K]: { type: 'leaf', groupId: 'g-1' } },
      activeGroupIdByWorktree: { [K]: 'g-1' },
      activeTabIdByWorktree: { [K]: 'tab-a' }
    },
    TEAM
  )
  const probe = ownerWindowProbe(r.runtime, r.profile, r.home)
  r.runtime.attachWindow(1)
  r.runtime.graphAuthority.status = 'ready'
  const saved = () => r.profile.getWorkspaceSession(TEAM).tabsByWorktree[K] ?? []
  return { r, K, probe, saved, before: await probe.ownerState() }
}

it("refuses a relay to the owner's window that names a teammate's workspace, and forwards the owner's", async () => {
  const { r, K, probe } = await besideOwnerWindow()
  try {
    const notifier = r.runtime['notifier']!
    expect(() => notifier.createTerminal(K, {})).toThrow(/window_relay_refused: createTerminal/)
    expect(() => notifier.renameTerminal('tab-a', 'x', K)).toThrow(/window_relay_refused/)
    // A fact the window mirrors is dropped, not thrown.
    notifier.workspaceSleepChanged?.({ worktreeId: K, phase: 'started' })
    const desktop = getRuntimeDesktopSurface()
    expect(() =>
      desktop.sendToWindow(1, 'terminal:requestTabMount', { worktreeId: K, tabId: 'tab-a' })
    ).toThrow(/window_relay_refused/)
    expect(probe.relays).toEqual([])

    notifier.createTerminal(r.home, {})
    notifier.renameTerminal('owner-tab', 'x', r.home)
    notifier.workspaceSleepChanged?.({ worktreeId: r.home, phase: 'started' })
    desktop.sendToWindow(1, 'terminal:requestTabMount', { worktreeId: r.home, tabId: 'owner-tab' })
    expect(probe.relays.map((relay) => relay.name)).toEqual([
      'createTerminal',
      'renameTerminal',
      'workspaceSleepChanged',
      'sendToWindow:terminal:requestTabMount'
    ])
  } finally {
    probe.close()
  }
})

it("keeps a teammate's live tabs, files included, through the owner's window graph", async () => {
  const { r, K, probe } = await besideOwnerWindow()
  try {
    await r.runtime.listMobileSessionTabs(`id:${K}`)
    const live = r.runtime['mobileSessionTabsByWorktree'].get(K)
    expect(live?.tabs.some((tab) => tab.type !== 'terminal')).toBe(true)

    await r.runtime.syncWindowGraph(1, { tabs: [], leaves: [], mobileSessionTabs: [] })
    // Read before anything hydrates it again from the saved partition.
    expect(r.runtime['mobileSessionTabsByWorktree'].get(K)?.tabs).toEqual(live?.tabs)
  } finally {
    probe.close()
  }
})
