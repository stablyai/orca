import { mainOwnsTabLayout } from './main-owned-tab-layout'
import {
  startWindowTabWithInputs,
  writeWindowTab,
  type WindowTabCreateOptions,
  type WindowTabStartInputs,
  type WindowTabStartHost
} from './window-tab-start-inputs'
import type { RuntimeNotifier } from '../../client/events/runtime-notifier-contract'
import type { WorkspaceSessionPartitionId } from '#shared/workspace-session/teammate-homes-session-partition'
import type { WindowLayoutCommand } from '../layout/runtime-layout-apply'
import type { LayoutApplyReply } from '#shared/workspace-layout/workspace-layout-command-types'
import type { TerminalCreateOptions } from './terminal-create-options'
import type { RuntimeTerminalCreate } from '#shared/terminal/runtime/runtime-terminal-create-contract'
import type { RestoredPane } from '../recovery/restored-pane-start'
import type { WorktreeStartupDraftPaste } from '../../workspaces/startup/runtime-worktree-agent-startup'
import type { PaneStartFacts } from '../surface/pane-start-facts'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'

export type WindowTabStartArgs = [
  worktreeId: string,
  pane: { tabId: string; leafId: string },
  opts: WindowTabCreateOptions & WindowTabStartInputs
]

export type WindowTabStartsHost = {
  getStore(): WindowTabStartHost['store']
  getNotifier(): Pick<RuntimeNotifier, 'startupDraftNotPasted'> | null
  getSessionHostIdsForTab(worktreeId: string, tabId: string): readonly WorkspaceSessionPartitionId[]
  applyLayoutCommand(command: WindowLayoutCommand): Promise<LayoutApplyReply>
  createTerminal(selector: string, opts: TerminalCreateOptions): Promise<RuntimeTerminalCreate>
  /** Null when another start of the pane already runs. */
  startPaneWith<T>(
    pane: RestoredPane,
    run: () => Promise<T>,
    ptyIdOf: (result: T) => string | null | undefined
  ): Promise<T> | null
  pasteStartupDraft(handle: string, draft: WorktreeStartupDraftPaste, onNotPasted: () => void): void
}

/** Starts the first terminal of a tab the window drew. */
export class WindowTabStarts {
  constructor(
    private readonly host: WindowTabStartsHost,
    private readonly paneStarts: PaneStartFacts
  ) {}

  /** Start the window's saved first pane under its ids; host_not_owned leaves the start to the window when main does not own the tab. */
  start(
    // The launch lifecycle runs as main's agent launches do, against the whole service.
    runtime: OrcaRuntimeService,
    ...[worktreeId, pane, opts]: WindowTabStartArgs
  ): Promise<RuntimeTerminalCreate> {
    if (!mainOwnsTabLayout(this.host.getSessionHostIdsForTab(worktreeId, pane.tabId))) {
      return Promise.reject(new Error('host_not_owned'))
    }
    const target = { worktreeId, ...pane }
    const draftNotPasted = (draft: { agent: TuiAgent }): void =>
      this.host
        .getNotifier()
        ?.startupDraftNotPasted?.({ worktreeId, tabId: pane.tabId, agent: draft.agent })
    const run = (): Promise<RuntimeTerminalCreate> =>
      startWindowTabWithInputs(
        {
          runtime,
          store: this.host.getStore(),
          pasteDraft: (handle, draft) =>
            this.host.pasteStartupDraft(handle, draft, () => draftNotPasted(draft)),
          draftNotPasted
        },
        target,
        opts,
        (createOpts) =>
          // Background: the window already shows the tab, so main reveals nothing.
          this.host.createTerminal(`id:${worktreeId}`, {
            ...createOpts,
            ...pane,
            presentation: 'background',
            keepPaneOnStartFailure: true,
            // The window's own new tab: a user act, as New Terminal is for a window spawn.
            wslUserAct: true
          })
      )
    const paneKey = `${pane.tabId}:${pane.leafId}`
    const { tabCreate, initialAgentStatus: launchStatus } = opts
    // One start per pane: a view's attach waits for this one, and a later startPane joins it.
    return (
      this.host.startPaneWith(
        target,
        async () => {
          await writeWindowTab(
            (command) => this.host.applyLayoutCommand(command),
            target,
            tabCreate
          )
          const created = await run()
          // Shown with the terminal it started, so every view that attaches seeds it, a reload too.
          if (launchStatus && created.ptyId && !created.isReattach) {
            this.paneStarts.launchStatuses.set(paneKey, launchStatus, { ptyId: created.ptyId })
          }
          return created
        },
        (created) => created.ptyId
      ) ??
      // Another start of the pane runs: the window attaches to that one.
      Promise.reject(new Error('terminal_pane_owner_changed'))
    )
  }
}
