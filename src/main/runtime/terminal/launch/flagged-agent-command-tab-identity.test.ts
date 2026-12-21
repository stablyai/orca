import { describe, expect, it, vi } from 'vitest'
import { terminalTabSchema } from '../../../../shared/workspace-session/workspace-session-tab-schemas'
import type { RuntimeNotifier } from '../../client/events/runtime-notifier-contract'
import type { RuntimePtyController } from '../lifecycle/runtime-pty-controller-contract'
import {
  REPO,
  WORKTREE_ID,
  setupMainOwnedWorkspace
} from '../layout/main-owned-workspace-runtime-fixture'

async function createFixture() {
  const fixture = await setupMainOwnedWorkspace()
  const { runtime } = fixture
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the test fixture's minimal store omits metadata readers that createTerminal and listMobileSessionTabs consult.
  const store = (runtime as unknown as { store: Record<string, unknown> }).store
  store.getWorktreeMeta = () => undefined
  store.getAllWorktreeMeta = () => ({})
  const spawns: Parameters<NonNullable<RuntimePtyController['spawn']>>[0][] = []
  const reveals: Parameters<NonNullable<RuntimeNotifier['revealTerminalSession']>>[1][] = []
  let seq = 0

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: createTerminal only invokes revealTerminalSession and rememberLaunchRecipe on the notifier.
  runtime.setNotifier({
    revealTerminalSession: async (_worktreeId: string, opts) => {
      reveals.push(opts)
      return { tabId: opts.tabId ?? '' }
    },
    rememberLaunchRecipe: () => undefined
  } as unknown as RuntimeNotifier)

  runtime.setPtyController({
    spawn: async (args) => {
      spawns.push(args)
      const id = `pty-created-${++seq}`
      if (args.tabId && args.leafId) {
        fixture.bindPane(args.tabId, args.leafId, id)
      }
      return { id }
    },
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null
  })

  vi.spyOn(runtime, 'resolveTerminalWorkspaceLaunchScope').mockResolvedValue({
    id: WORKTREE_ID,
    path: REPO.path,
    connectionId: null,
    repo: null,
    folderWorkspace: null
  })

  const publishedTab = (tabId: string) => {
    const { snapshot, unsubscribe } = runtime.subscribeWorkspaceLayouts(() => {})
    unsubscribe()
    const ws = snapshot.find((entry) => entry.key === WORKTREE_ID)?.layout
    const tab = ws?.tabs.find((entry) => entry.entityId === tabId)
    if (!tab) {
      throw new Error(`Expected published tab ${tabId}`)
    }
    return tab.terminal
  }

  return { fixture, runtime, spawns, reveals, publishedTab }
}

function createdIds(created: { ptyId?: string | null; tabId?: string }): {
  ptyId: string
  tabId: string
} {
  if (!created.ptyId || !created.tabId) {
    throw new Error('Expected created terminal to include ptyId and tabId')
  }
  return { ptyId: created.ptyId, tabId: created.tabId }
}

describe('flagged agent CLI command tab identity (#16791)', () => {
  it('surfaces launchCommandAgent on layout, mobile session, and reveal tabs without making the launch managed', async () => {
    const { fixture, runtime, spawns, reveals, publishedTab } = await createFixture()

    const background = createdIds(
      await runtime.createTerminal(WORKTREE_ID, {
        command: 'claude --dangerously-skip-permissions',
        presentation: 'background'
      })
    )
    expect(spawns[0]?.launchAgent).toBeUndefined()
    expect(spawns[0]?.launchConfig).toBeUndefined()

    const pty = fixture.ptyRecord(background.ptyId)
    expect(pty && 'launchAgent' in pty ? pty.launchAgent : undefined).toBeNull()
    expect(pty && 'launchCommandAgent' in pty ? pty.launchCommandAgent : undefined).toBe('claude')

    const savedBgTab = fixture
      .session()
      .tabsByWorktree[WORKTREE_ID]?.find((tab) => tab.id === background.tabId)
    expect(savedBgTab?.launchAgent).toBe('claude')
    expect(savedBgTab?.launchAgentUnmanaged).toBe(true)
    expect(publishedTab(background.tabId)?.launchAgent).toBe('claude')

    const mobileBg = await runtime.listMobileSessionTabs(`id:${WORKTREE_ID}`)
    const mobileBgTab = mobileBg.tabs.find(
      (tab) => tab.type === 'terminal' && tab.ptyId === background.ptyId
    )
    expect(mobileBgTab?.type === 'terminal' ? mobileBgTab.launchAgent : undefined).toBe('claude')

    const focused = createdIds(
      await runtime.createTerminal(WORKTREE_ID, {
        command: 'claude --dangerously-skip-permissions',
        presentation: 'focused'
      })
    )
    expect(spawns[1]?.launchAgent).toBeUndefined()
    expect(spawns[1]?.launchConfig).toBeUndefined()
    expect(reveals[0]?.launchAgent).toBe('claude')
    expect(publishedTab(focused.tabId)?.launchAgent).toBe('claude')

    const managed = createdIds(
      await runtime.createTerminal(WORKTREE_ID, {
        launchAgent: 'claude',
        presentation: 'background'
      })
    )
    const savedManagedTab = fixture
      .session()
      .tabsByWorktree[WORKTREE_ID]?.find((tab) => tab.id === managed.tabId)
    expect(savedManagedTab?.launchAgent).toBe('claude')
    expect(savedManagedTab?.launchAgentUnmanaged).toBeUndefined()
  })

  it('keeps flagged-command launchAgent display-only on restore and clears both fields with clearLaunchAgent', async () => {
    const { fixture, runtime, spawns } = await createFixture()
    const resolveCommand = vi
      .spyOn(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: spy targets the protected restore helper on OrcaRuntimeService.
        runtime as unknown as { resolveMobileSessionTerminalCommand: () => Promise<unknown> },
        'resolveMobileSessionTerminalCommand'
      )
      .mockResolvedValue({ command: 'claude', launchAgent: 'claude' })

    const created = createdIds(
      await runtime.createTerminal(WORKTREE_ID, {
        command: 'claude --dangerously-skip-permissions',
        presentation: 'background'
      })
    )
    const savedBefore = fixture
      .session()
      .tabsByWorktree[WORKTREE_ID]?.find((tab) => tab.id === created.tabId)
    if (!savedBefore) {
      throw new Error('Expected saved tab for created flagged-command terminal')
    }
    expect(savedBefore.launchAgent).toBe('claude')
    expect(savedBefore.launchAgentUnmanaged).toBe(true)

    const parsedBefore = terminalTabSchema.parse(savedBefore)
    expect(parsedBefore.launchAgentUnmanaged).toBe(true)
    expect(
      terminalTabSchema.parse({ ...savedBefore, launchAgentUnmanaged: false }).launchAgentUnmanaged
    ).toBeUndefined()

    const layout = fixture.session().terminalLayoutsByTabId[created.tabId]
    const leafId = layout?.root?.type === 'leaf' ? layout.root.leafId : undefined
    if (!layout || !leafId) {
      throw new Error('Expected single-leaf layout for created flagged-command tab')
    }
    const current = fixture.session()
    fixture.setSession({
      ...current,
      tabsByWorktree: {
        ...current.tabsByWorktree,
        [WORKTREE_ID]: (current.tabsByWorktree[WORKTREE_ID] ?? []).map((tab) =>
          tab.id === created.tabId ? { ...parsedBefore, ptyId: null } : tab
        )
      },
      terminalLayoutsByTabId: {
        ...current.terminalLayoutsByTabId,
        [created.tabId]: { ...layout, ptyIdsByLeafId: {} }
      }
    })

    const spawnCountBeforeRestore = spawns.length
    const restored = await runtime.ensureRestoredPaneStarted({
      worktreeId: WORKTREE_ID,
      tabId: created.tabId,
      leafId
    })
    expect(restored?.id).toBeTruthy()
    expect(resolveCommand).not.toHaveBeenCalled()
    expect(spawns).toHaveLength(spawnCountBeforeRestore + 1)
    const restoreSpawn = spawns[spawnCountBeforeRestore]
    expect(restoreSpawn).toBeDefined()
    expect(restoreSpawn?.command).toBeUndefined()
    expect(restoreSpawn?.launchAgent).toBeUndefined()

    const cleared = await runtime.applyLayoutCommand({
      type: 'setTabProps',
      workspace: WORKTREE_ID,
      tabId: created.tabId,
      clearLaunchAgent: true
    })
    expect(cleared.ok).toBe(true)
    const savedAfter = fixture
      .session()
      .tabsByWorktree[WORKTREE_ID]?.find((tab) => tab.id === created.tabId)
    expect(savedAfter).toBeDefined()
    expect(savedAfter?.launchAgent).toBeUndefined()
    expect(savedAfter?.launchAgentUnmanaged).toBeUndefined()
  })

  it('leaves launchAgent unset for headless one-shot agent commands and plain shell commands', async () => {
    const { fixture, runtime, reveals, publishedTab } = await createFixture()

    const headless = createdIds(
      await runtime.createTerminal(WORKTREE_ID, {
        command: 'claude --print "hello"',
        presentation: 'focused'
      })
    )
    const shell = createdIds(
      await runtime.createTerminal(WORKTREE_ID, {
        command: 'echo hi',
        presentation: 'focused'
      })
    )

    for (const created of [headless, shell]) {
      const savedTab = fixture
        .session()
        .tabsByWorktree[WORKTREE_ID]?.find((tab) => tab.id === created.tabId)
      expect(savedTab).toBeDefined()
      expect(savedTab?.launchAgent).toBeUndefined()
      const publishedTerminal = publishedTab(created.tabId)
      expect(publishedTerminal).toBeDefined()
      expect(publishedTerminal?.launchAgent).toBeUndefined()
    }

    const mobile = await runtime.listMobileSessionTabs(`id:${WORKTREE_ID}`)
    for (const created of [headless, shell]) {
      const mobileTab = mobile.tabs.find(
        (tab) => tab.type === 'terminal' && tab.ptyId === created.ptyId
      )
      expect(mobileTab).toBeDefined()
      expect(mobileTab?.type === 'terminal' ? mobileTab.launchAgent : undefined).toBeUndefined()
    }

    expect(reveals[0]?.launchAgent).toBeUndefined()
    expect(reveals[1]?.launchAgent).toBeUndefined()
  })
})
