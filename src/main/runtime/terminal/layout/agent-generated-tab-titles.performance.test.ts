import { expect, it } from 'vitest'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { RenameTabsCommand } from '#shared/workspace-layout/workspace-layout-command-types'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { createGlobalSettingsFixture } from '#shared/settings/global-settings-test-fixture'
import {
  asLoaded,
  build,
  terminalTab,
  testContext,
  WS
} from '#shared/workspace-layout/commands/workspace-layout-command.test-fixture'
import { saveWorkspaceLayout } from '#shared/workspace-layout/persistence/workspace-layout-save'
import { collectLayoutLeafIdsInOrder } from '#shared/workspace-layout/terminal-topology/terminal-pane-tree'
import { paneKeyOf } from '#shared/workspace-layout/workspace-layout-model'
import { AgentGeneratedTabTitles } from './agent-generated-tab-titles'

// #89265 read terminalLayoutsByTabId on every ordinary prompt-bearing status update.
it.each([100, 1000])(
  'skips split layout reads and renames across %i ordinary prompt-bearing statuses',
  async (count) => {
    const ctx = testContext()
    const created = build(ctx, [{ type: 'createTerminalTab', workspace: WS }])
    const tabId = created.results[0]!.tabId!
    const { model } = build(
      ctx,
      [{ type: 'renameTab', workspace: WS, tabId, kind: 'generated', title: 'Existing task' }],
      created.model
    )
    const saved = saveWorkspaceLayout(asLoaded(model))
    const tab = terminalTab(model, tabId)
    const paneKey = paneKeyOf(tab.entityId, collectLayoutLeafIdsInOrder(tab.panes.root)[0]!)

    let layoutReads = 0
    let applyCalls = 0
    let flushes = 0
    let notifyFlush: (() => void) | null = null
    let inFlightApply: Promise<void> = Promise.resolve()

    const session = Object.defineProperty({ ...saved }, 'terminalLayoutsByTabId', {
      enumerable: true,
      get() {
        layoutReads += 1
        return saved.terminalLayoutsByTabId
      }
    })

    const settings = createGlobalSettingsFixture({ tabAutoGenerateTitle: true })
    const titles = new AgentGeneratedTabTitles({
      getStore: () => ({
        getSettings: () => {
          flushes += 1
          notifyFlush?.()
          notifyFlush = null
          return settings
        },
        getWorkspaceSession: () => session
      }),
      getTerminalWorktreeIdForPaneKey: () => WS,
      getWorkspaceSessionHostIdsForTab: () => [LOCAL_EXECUTION_HOST_ID],
      orchestrationForPaneKey: () => undefined,
      apply: () => {
        applyCalls += 1
        const done = Promise.resolve()
        inFlightApply = done
        return done.then(() => ({ ok: true as const, result: {} }))
      }
    })

    const waitForBatch = async (fromFlush: number) => {
      if (flushes === fromFlush) {
        await new Promise<void>((resolve) => {
          notifyFlush = resolve
        })
      }
      await inFlightApply
    }

    const ordinary = (i: number): AgentStatusIpcPayload => ({
      paneKey,
      worktreeId: WS,
      connectionId: null,
      receivedAt: i,
      stateStartedAt: i,
      state: 'working',
      prompt: `Follow up prompt ${i}`,
      agentType: 'claude'
    })

    let batch = flushes
    for (let i = 0; i < count; i++) {
      titles.noteStatus(ordinary(i))
    }
    await waitForBatch(batch)

    expect(layoutReads).toBe(0)
    expect(applyCalls).toBe(0)

    // One clear reads the split layout once and applies one rename.
    batch = flushes
    titles.noteStatus({ ...ordinary(count), state: 'done', prompt: '' }, true)
    await waitForBatch(batch)

    expect(layoutReads).toBe(1)
    expect(applyCalls).toBe(1)
  }
)

// #89265 re-sent unchanged generated titles when clear + same-title prompt coalesced in one batch.
it.each([100, 1000])(
  'drops net-equal coalesced clear-and-same-title renames across %i tabs',
  async (count) => {
    const initialTitle = 'Fix login redirect'
    const ctx = testContext()
    const created = build(ctx, [{ type: 'createTerminalTab', workspace: WS }])
    const templateTabId = created.results[0]!.tabId!
    const { model } = build(
      ctx,
      [
        {
          type: 'renameTab',
          workspace: WS,
          tabId: templateTabId,
          kind: 'generated',
          title: initialTitle
        }
      ],
      created.model
    )
    const template = saveWorkspaceLayout(asLoaded(model))
    const templateTab = template.tabsByWorktree[WS]![0]!
    const templateLayout = template.terminalLayoutsByTabId[templateTabId]!

    const tabsByWorktree: typeof template.tabsByWorktree = {}
    const terminalLayoutsByTabId: typeof template.terminalLayoutsByTabId = {}
    const entries: { workspace: string; tabId: string; paneKey: string }[] = []
    for (let i = 0; i < count; i++) {
      const workspace = `${WS}-${i}`
      const tabId = `tab-${i}`
      const leafId = `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`
      tabsByWorktree[workspace] = [
        { ...templateTab, id: tabId, worktreeId: workspace, generatedTitle: initialTitle }
      ]
      terminalLayoutsByTabId[tabId] = {
        ...templateLayout,
        root: { type: 'leaf', leafId }
      }
      entries.push({ workspace, tabId, paneKey: paneKeyOf(tabId, leafId) })
    }
    const session = { ...template, tabsByWorktree, terminalLayoutsByTabId }

    let applyCalls = 0
    let equalEntries = 0
    const applied: RenameTabsCommand[] = []
    let flushes = 0
    let notifyFlush: (() => void) | null = null
    let inFlightApply: Promise<void> = Promise.resolve()

    const settings = createGlobalSettingsFixture({ tabAutoGenerateTitle: true })
    const titles = new AgentGeneratedTabTitles({
      getStore: () => ({
        getSettings: () => {
          flushes += 1
          notifyFlush?.()
          notifyFlush = null
          return settings
        },
        getWorkspaceSession: () => session
      }),
      getTerminalWorktreeIdForPaneKey: () => null,
      getWorkspaceSessionHostIdsForTab: () => [LOCAL_EXECUTION_HOST_ID],
      orchestrationForPaneKey: () => undefined,
      apply: (command) => {
        applyCalls += 1
        applied.push(command)
        for (const rename of command.renames) {
          const tab = tabsByWorktree[rename.workspace]?.find((t) => t.id === rename.tabId)
          if (tab && (tab.generatedTitle ?? null) === rename.title) {
            equalEntries += 1
          }
          if (tab) {
            tab.generatedTitle = rename.title
          }
        }
        const done = Promise.resolve()
        inFlightApply = done
        return done.then(() => ({ ok: true as const, result: {} }))
      }
    })

    const waitForBatch = async (fromFlush: number) => {
      if (flushes === fromFlush) {
        await new Promise<void>((resolve) => {
          notifyFlush = resolve
        })
      }
      await inFlightApply
    }

    const row = (
      entry: { workspace: string; paneKey: string },
      prompt: string,
      at: number
    ): AgentStatusIpcPayload => ({
      paneKey: entry.paneKey,
      worktreeId: entry.workspace,
      connectionId: null,
      receivedAt: at,
      stateStartedAt: at,
      state: prompt ? 'working' : 'done',
      prompt,
      agentType: 'claude'
    })

    // A -> clear -> A coalesced in one synchronous batch across all tabs emits 0 equal entries and 0 applies.
    let batch = flushes
    for (let i = 0; i < count; i++) {
      const entry = entries[i]!
      titles.noteStatus(row(entry, '', i * 2), true)
      titles.noteStatus(row(entry, initialTitle, i * 2 + 1))
    }
    await waitForBatch(batch)

    expect(equalEntries).toBe(0)
    expect(applyCalls).toBe(0)

    // Clear-only still clears the stored title.
    const first = entries[0]!
    batch = flushes
    titles.noteStatus(row(first, '', count * 2), true)
    await waitForBatch(batch)
    expect(applyCalls).toBe(1)
    expect(applied.at(-1)?.renames).toEqual([
      { workspace: first.workspace, tabId: first.tabId, title: null, replaceExisting: true }
    ])

    // Coalesced clear -> different replacement -> follow-up applies the replacement once and keeps it sticky.
    const second = entries[1]!
    batch = flushes
    titles.noteStatus(row(second, '', count * 2 + 1), true)
    titles.noteStatus(row(second, 'Ship billing retry', count * 2 + 2))
    titles.noteStatus(row(second, 'Follow up after billing retry', count * 2 + 3))
    await waitForBatch(batch)
    expect(applyCalls).toBe(2)
    expect(applied.at(-1)?.renames).toEqual([
      {
        workspace: second.workspace,
        tabId: second.tabId,
        title: 'Ship billing retry',
        replaceExisting: true
      }
    ])

    // A later ordinary prompt does not replace the sticky title.
    batch = flushes
    titles.noteStatus(row(second, 'Later unrelated prompt', count * 2 + 4))
    await waitForBatch(batch)
    expect(applyCalls).toBe(2)
    expect(equalEntries).toBe(0)
  }
)
