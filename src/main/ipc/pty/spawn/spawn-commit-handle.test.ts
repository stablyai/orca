import { expect, it } from 'vitest'
import {
  LEAF_B,
  setupMainOwnedWorkspace,
  WORKTREE_ID
} from '../../../runtime/terminal/layout/main-owned-workspace-runtime-fixture'
import type { Store } from '../../../persistence/loading-store/store'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import { clearProviderPtyState } from '../provider/state-cleanup'
import { commitPtySpawn } from './spawn-commit-assembly'

const TAB_ID = 'tab-new'
const PTY_ID = 'pty-new'
const HANDLE = 'term_33333333-3333-4333-8333-333333333333'

it('lists a new terminal under its own handle while its pane binding is still saving', async () => {
  const { runtime, bindPane, session, setSession } = await setupMainOwnedWorkspace()
  const [firstTab] = session().tabsByWorktree[WORKTREE_ID]!
  setSession({
    ...session(),
    tabsByWorktree: { [WORKTREE_ID]: [firstTab!, { ...firstTab!, id: TAB_ID, ptyId: null }] },
    terminalLayoutsByTabId: {
      ...session().terminalLayoutsByTabId,
      [TAB_ID]: {
        root: { type: 'leaf', leafId: LEAF_B },
        activeLeafId: LEAF_B,
        expandedLeafId: null
      }
    }
  })
  const listedHandle = async (): Promise<unknown> => {
    const { tabs } = await runtime.listMobileSessionTabs(`id:${WORKTREE_ID}`)
    const tab = tabs.find((row) => row.type === 'terminal' && row.parentTabId === TAB_ID)
    return tab?.type === 'terminal' ? tab.terminal : undefined
  }
  let listedDuringSave: unknown
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a commit with a pane binding reads the session and saves the binding, nothing else.
  const store = {
    getWorkspaceSession: session,
    parts: {
      ptyBindings: {
        persistPtyBinding: async () => {
          bindPane(TAB_ID, LEAF_B, PTY_ID)
          listedDuringSave = await listedHandle()
          return true
        }
      }
    }
  } as unknown as Store
  try {
    runtime.setPtyController({
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => null,
      listProcesses: async () => [{ id: PTY_ID, cwd: '/workspace', title: 'shell' }]
    })
    runtime.onPtySpawned(PTY_ID)
    await commitPtySpawn({
      state: {
        deps: { runtime, sendPtySpawnedToRenderer: () => {} },
        args: { cols: 80, rows: 24, worktreeId: WORKTREE_ID, tabId: TAB_ID },
        result: { id: PTY_ID },
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only a failed save calls the provider.
        provider: {} as IPtyProvider,
        cwd: undefined,
        metadataLeafId: LEAF_B,
        pendingRegistrationPtyId: null,
        effectiveSessionAppId: undefined,
        stablePaneOwner: null,
        provisionalPtySize: undefined,
        isDaemonHostSpawn: false,
        codexResumeHomeSelected: false,
        selectedCodexHomePath: null,
        codexSelectionTarget: { runtime: 'host' },
        codexHomeLaunchStartedAt: undefined,
        codexHomeLaunchStartedSequence: undefined,
        reattachedCodexHomeRoutes: new Map(),
        launchCommand: undefined,
        preSpawnHiddenMarkId: null
      },
      nativeWindowsConptySpawn: false,
      seedPaneKey: null,
      paneBinding: {
        store,
        binding: { worktreeId: WORKTREE_ID, tabId: TAB_ID, leafId: LEAF_B, ptyId: PTY_ID },
        refusal: 'terminal_pane_owner_changed',
        failureLog: 'save failed'
      },
      registration: {
        store: undefined,
        worktreeId: WORKTREE_ID,
        shellOverride: undefined,
        rendererLaunchAuthority: null,
        launchedAgent: null,
        freshSpawn: false
      },
      preAllocatedHandle: HANDLE,
      paneKey: null,
      resumeArgvDropped: false,
      codexLaunchEnv: undefined,
      initiallyHidden: false,
      hiddenDelivery: 'runtime-owned',
      response: { id: PTY_ID }
    })

    expect(listedDuringSave).toEqual(HANDLE)
    expect(await listedHandle()).toEqual(HANDLE)
  } finally {
    clearProviderPtyState(PTY_ID, { exitProven: true })
    await runtime.onPtyExit(PTY_ID, 0)
  }
})
