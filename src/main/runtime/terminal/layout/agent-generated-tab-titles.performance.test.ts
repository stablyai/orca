import { expect, it } from 'vitest'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import {
  asLoaded,
  build,
  terminalTab,
  testContext,
  WS
} from '../../../../shared/workspace-layout/commands/workspace-layout-command.test-fixture'
import { saveWorkspaceLayout } from '../../../../shared/workspace-layout/persistence/workspace-layout-save'
import { collectLayoutLeafIdsInOrder } from '../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import { paneKeyOf } from '../../../../shared/workspace-layout/workspace-layout-model'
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

    const titles = new AgentGeneratedTabTitles({
      getStore: () => ({
        getSettings: () => {
          flushes += 1
          notifyFlush?.()
          notifyFlush = null
          return { tabAutoGenerateTitle: true } as never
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
