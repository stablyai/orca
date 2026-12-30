// Main-owned starts retain a failed pane with its reason, even when failure preceded layout persistence.
import { allocateTerminalPaneIdentity } from '../identity/runtime-terminal-pane-identity'
import { DataAccountError } from '#shared/agent-launch/environment/managed-data-account-resume'
import { isResumableTuiAgent } from '#shared/agent-session/lifecycle/agent-session-resume'
import { PaneOwnerContentionError } from '../../../providers/pty/pane-owner-contention-error'
import { isHostShuttingDown } from '../../../host/host-shutdown-state'
import { paneStartFailure } from '../surface/pane-start-statuses'
import type { TerminalCreateOptions } from './terminal-create-options'
import type { RuntimeTerminalCreate } from '#shared/terminal/runtime/runtime-terminal-create-contract'
import {
  resolveTerminalCreateScope,
  type ResolveTerminalLaunchScope,
  type TerminalWorkspaceCreationEvidence
} from './terminal-workspace-launch-target'
import type { WindowLayoutCommand } from '../layout/runtime-layout-apply'
import type { LayoutApplyReply } from '#shared/workspace-layout/workspace-layout-command-types'
import type { PaneStartFacts } from '../surface/pane-start-facts'

export type FailedStartPane = { tabId: string; leafId: string }

/** Runs `start` under ids drawn up front, so a failure at any step can still name its pane. */
async function startKeepingFailedPane<T>(
  hinted: { tabId?: string; leafId?: string },
  start: (pane: FailedStartPane) => Promise<T>,
  keep: (pane: FailedStartPane, error: unknown) => Promise<void>
): Promise<T> {
  const { tabId, leafId } = allocateTerminalPaneIdentity(hinted)
  try {
    return await start({ tabId, leafId })
  } catch (error) {
    await keep({ tabId, leafId }, error).catch((keepError: unknown) => {
      console.warn('[terminal] could not keep the pane of a failed start:', keepError)
    })
    throw error
  }
}

type CreateTerminal = (
  selector?: string,
  opts?: TerminalCreateOptions,
  ...evidence: TerminalWorkspaceCreationEvidence
) => Promise<RuntimeTerminalCreate>

export type FailedStartPanesHost = {
  resolveLaunchScope: ResolveTerminalLaunchScope
  applyLayoutCommand(command: WindowLayoutCommand): Promise<LayoutApplyReply>
}

/** Creates terminals, keeping the pane of a start that failed when its caller asks to see why. */
export class FailedStartPanes {
  constructor(
    private readonly host: FailedStartPanesHost,
    private readonly creation: { create: CreateTerminal },
    private readonly paneStarts: PaneStartFacts
  ) {}

  // Not async, so a plain create gains no extra await.
  create(
    worktreeSelector?: string,
    opts: TerminalCreateOptions = {},
    ...evidence: TerminalWorkspaceCreationEvidence
  ): Promise<RuntimeTerminalCreate> {
    // Keep main-owned failed panes visible regardless of which start step failed.
    if (opts.keepPaneOnStartFailure && worktreeSelector !== undefined) {
      return startKeepingFailedPane(
        opts,
        (pane) =>
          opts.startFailure
            ? Promise.reject(opts.startFailure)
            : this.creation.create(worktreeSelector, { ...opts, ...pane }, ...evidence),
        (pane, error) => this.keep(worktreeSelector, pane, opts, error, ...evidence)
      )
    }
    return this.creation.create(worktreeSelector, opts, ...evidence)
  }

  /** Through main's create rules, so a pane the user closed meanwhile is refused, not restored. */
  private async keep(
    worktreeSelector: string,
    pane: FailedStartPane,
    opts: TerminalCreateOptions,
    error: unknown,
    ...evidence: TerminalWorkspaceCreationEvidence
  ): Promise<void> {
    const { title, wslUserAct, startFailureShown } = opts
    const shown = startFailureShown ? startFailureShown(error) : error
    // Contention: another owner's terminal runs in the pane and the window attaches to it.
    // Quit: the start was cut short, not failed, and the failure shown is memory only; a tab its
    // start wrote first restores unstarted and starts on view.
    if (error instanceof PaneOwnerContentionError || shown === null || isHostShuttingDown()) {
      return
    }
    // The failed start retains both its captured owner and the same user's act.
    const workspace = await resolveTerminalCreateScope(
      this.host.resolveLaunchScope,
      worktreeSelector,
      { wslUserAct },
      evidence
    )
    const create = { type: 'createTerminalTab' as const, workspace: workspace.id, ...pane }
    const reply = await this.host.applyLayoutCommand(title ? { ...create, title } : create)
    // `tab_exists`: the start wrote this pane before failing and kept it.
    if (reply.ok || reply.code === 'tab_exists') {
      await this.keepRefusedConversation(workspace.id, pane, opts, error)
      this.paneStarts.startStatuses.set(`${pane.tabId}:${pane.leafId}`, paneStartFailure(shown))
    }
  }

  /** A conversation opened from history has no record yet: without one, Try again finds nothing to start. */
  private async keepRefusedConversation(
    workspace: string,
    { tabId, leafId }: FailedStartPane,
    { launchAgent, resumeProviderSession, launchConfig }: TerminalCreateOptions,
    error: unknown
  ): Promise<void> {
    if (
      !(error instanceof DataAccountError) ||
      !resumeProviderSession ||
      !launchConfig ||
      !isResumableTuiAgent(launchAgent)
    ) {
      return
    }
    const paneKey = `${tabId}:${leafId}`
    const now = Date.now()
    await this.host.applyLayoutCommand({
      type: 'sleep',
      workspace,
      tabId,
      paneKeys: [paneKey],
      recordOnly: true,
      records: [
        {
          paneKey,
          tabId,
          worktreeId: workspace,
          agent: launchAgent,
          providerSession: resumeProviderSession,
          prompt: '',
          state: 'done',
          capturedAt: now,
          updatedAt: now,
          launchConfig,
          origin: 'worktree-sleep',
          restoreOnTabOpenOnly: true
        }
      ]
    })
  }
}
