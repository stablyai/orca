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
import {
  applyLayoutCommand,
  renameTabCommandsOf
} from '../../../../shared/workspace-layout/workspace-layout-commands'
import { AgentGeneratedTabTitles } from './agent-generated-tab-titles'

const status = (paneKey: string, prompt: string): AgentStatusIpcPayload => ({
  paneKey,
  worktreeId: WS,
  connectionId: null,
  receivedAt: 1,
  stateStartedAt: 1,
  state: prompt ? 'working' : 'done',
  prompt,
  agentType: 'claude'
})

const flush = async () => {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve()
  }
}

it('clears generated titles on /clear and renames after clear without touching protected or split tabs', async () => {
  const ctx = testContext()
  let { model, results } = build(ctx, [
    { type: 'createTerminalTab', workspace: WS },
    { type: 'createTerminalTab', workspace: WS },
    { type: 'createTerminalTab', workspace: WS, quickCommandLabel: 'Dev' },
    { type: 'createTerminalTab', workspace: WS }
  ])
  const [singleId, customId, quickId, splitId] = results.map((r) => r.tabId!)
  model = build(
    ctx,
    [
      { type: 'renameTab', workspace: WS, tabId: customId, kind: 'custom', title: 'Pinned' },
      {
        type: 'splitPane',
        workspace: WS,
        tabId: splitId,
        leafId: results[3]!.leafId!,
        direction: 'vertical'
      },
      {
        type: 'renameTab',
        workspace: WS,
        tabId: customId,
        kind: 'generated',
        title: 'Keep custom'
      },
      { type: 'renameTab', workspace: WS, tabId: quickId, kind: 'generated', title: 'Keep quick' },
      { type: 'renameTab', workspace: WS, tabId: splitId, kind: 'generated', title: 'Keep split' }
    ],
    model
  ).model

  let hold: { started: () => void; wait: Promise<void> } | null = null
  const titles = new AgentGeneratedTabTitles({
    getStore: () => ({
      getSettings: () => ({ tabAutoGenerateTitle: true }) as never,
      getWorkspaceSession: () => saveWorkspaceLayout(asLoaded(model))
    }),
    getTerminalWorktreeIdForPaneKey: () => WS,
    getWorkspaceSessionHostIdsForTab: () => [LOCAL_EXECUTION_HOST_ID],
    orchestrationForPaneKey: () => undefined,
    apply: async (command) => {
      if (hold) {
        const current = hold
        hold = null
        current.started()
        await current.wait
      }
      for (const rename of renameTabCommandsOf(command)) {
        const applied = applyLayoutCommand(model, rename, ctx)
        if (applied.ok) {
          model = applied.model
        }
      }
      return { ok: true, result: {} }
    }
  })

  const pane = (tabId: string) => {
    const tab = terminalTab(model, tabId)
    return paneKeyOf(tab.entityId, collectLayoutLeafIdsInOrder(tab.panes.root)[0]!)
  }

  // A -> clear drops the single-pane title and leaves custom, quick, and split tabs untouched.
  titles.noteStatus(status(pane(singleId), 'Fix login redirect'))
  await flush()
  expect(terminalTab(model, singleId).generatedTitle).toBe('Fix login redirect')

  for (const id of [singleId, customId, quickId, splitId]) {
    titles.noteStatus(status(pane(id), ''), true)
  }
  await flush()
  expect(terminalTab(model, singleId).generatedTitle).toBeNull()
  expect(terminalTab(model, customId).generatedTitle).toBe('Keep custom')
  expect(terminalTab(model, quickId).generatedTitle).toBe('Keep quick')
  expect(terminalTab(model, splitId).generatedTitle).toBe('Keep split')

  // Hold A's apply so clear + B coalesce in the next batch, then ordinary C preserves B.
  let markStarted!: () => void
  let release!: () => void
  const started = new Promise<void>((r) => {
    markStarted = r
  })
  hold = {
    started: markStarted,
    wait: new Promise<void>((r) => {
      release = r
    })
  }
  titles.noteStatus(status(pane(singleId), 'Audit billing webhook'))
  await started
  titles.noteStatus(status(pane(singleId), ''), true)
  titles.noteStatus(status(pane(singleId), 'Migrate postgres pool'))
  release()
  await flush()
  expect(terminalTab(model, singleId).generatedTitle).toBe('Migrate postgres pool')

  titles.noteStatus(status(pane(singleId), 'Unrelated follow up prompt'))
  await flush()
  expect(terminalTab(model, singleId).generatedTitle).toBe('Migrate postgres pool')
})
