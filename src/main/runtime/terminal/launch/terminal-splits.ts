import {
  RendererSplitLedger,
  splitRetryUnknownError,
  type RendererSplit
} from './terminal-split-retry'
import { applyRemoteViewerLaunchEnv } from './remote-viewer-launch-env'
import { getPtyExecutionHost } from '#shared/terminal/pty/lifecycle/terminal-execution-host'
import { parseResumeInvocations } from '../../../ai-vault/structured-sessions/resume-invocations'
import { resolveTerminalLaunchCwd } from '#shared/shell/launch/terminal-startup-cwd'
import { physicalWorkspaceOf } from '#shared/workspace/identity/person-workspace-key'
import { randomUUID } from 'node:crypto'
import type { TerminalSplitOptions, PtyTerminalSplits } from './pty-terminal-splits'
import type { LivePtyHandle } from '../identity/terminal-handle-records'
import type { RuntimeLeafRecord } from '../records/runtime-terminal-state-records'
import type { ResolveTerminalLaunchScope } from './terminal-workspace-launch-target'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import type { RuntimeNotifier } from '../../client/events/runtime-notifier-contract'
import type { MainPaneSplits } from './main-pane-splits'
import type { RuntimeAgentLaunchPreparation } from './runtime-agent-launch-preparation'
import type { TerminalPaneWaits } from '../view/terminal-pane-waits'
import type { Worktree } from '#shared/worktree/types'
import type { RuntimeTerminalSplit } from '#shared/terminal/runtime/runtime-terminal-contracts'

type SplitTerminalOptions = TerminalSplitOptions & {
  notifyEqualizedSplit?: boolean
  /** The leaf id a timed-out split reported: wait for that pane instead of splitting again. */
  retrySplit?: string
}

export type TerminalSplitsHost = {
  getLivePty(handle: string): LivePtyHandle | null
  getLiveLeaf(handle: string): { leaf: RuntimeLeafRecord }
  assertGraphReady(): void
  resolveLaunchScope: ResolveTerminalLaunchScope
  getWorkspaceSession(worktreeId: string): WorkspaceSessionState | null
  getNotifier(): Pick<RuntimeNotifier, 'splitTerminal'> | null
}

/** Splits a terminal wherever its tab lives: in main, beside a terminal main runs, or in the window. */
export class TerminalSplits {
  private readonly rendererSplits = new RendererSplitLedger()

  constructor(
    private readonly host: TerminalSplitsHost,
    private readonly mainPanes: MainPaneSplits,
    private readonly ptyTerminals: PtyTerminalSplits,
    private readonly launches: RuntimeAgentLaunchPreparation,
    private readonly paneWaits: TerminalPaneWaits
  ) {}

  async split(
    handle: string,
    options: SplitTerminalOptions = {},
    // Internal creation evidence; RPC and preload callers never supply it.
    createdWorktree?: Worktree
  ): Promise<RuntimeTerminalSplit> {
    const opts = applyRemoteViewerLaunchEnv(options, options.terminalImageViewerSupported)
    const livePty = this.host.getLivePty(handle)
    if (livePty && opts.retrySplit) {
      // Main starts these splits itself and answers without the window, so none can be pending.
      throw splitRetryUnknownError(livePty.record.tabId, opts.retrySplit)
    }
    if (livePty) {
      return await this.ptyTerminals.split(livePty.pty, opts, createdWorktree)
    }
    this.host.assertGraphReady()
    const { leaf } = this.host.getLiveLeaf(handle)
    const direction = opts.direction ?? 'horizontal'
    // Main writes the split and starts its terminal; the window attaches to it.
    if (this.mainPanes.ownsTabLayout(leaf.worktreeId, leaf.tabId)) {
      if (opts.retrySplit) {
        throw splitRetryUnknownError(leaf.tabId, opts.retrySplit)
      }
      return this.mainPanes.split(
        { worktreeId: leaf.worktreeId, tabId: leaf.tabId, leafId: leaf.leafId },
        {
          direction,
          equalize: opts.equalize,
          inheritCwd: { ptyId: leaf.ptyId },
          command: opts.command,
          env: opts.env,
          envToDelete: opts.envToDelete,
          activate: opts.activate,
          ...(opts.wslUserAct ? { wslUserAct: true } : {}),
          ...(opts.preAllocatedHandle ? { preAllocatedHandle: opts.preAllocatedHandle } : {})
        }
      )
    }

    if (opts.retrySplit) {
      // Retries only wait: reissuing during a pending start or remount gap could execute the command twice.
      const split = this.rendererSplits.get(opts.retrySplit)
      if (split?.tabId !== leaf.tabId) {
        throw splitRetryUnknownError(leaf.tabId, opts.retrySplit)
      }
      return await this.awaitRendererSplit(split, opts.retrySplit)
    }
    if (
      opts.command &&
      !getPtyExecutionHost(leaf.ptyId) &&
      parseResumeInvocations(opts.command).length > 0
    ) {
      const workspace = await this.host.resolveLaunchScope(
        `id:${physicalWorkspaceOf(leaf.worktreeId)}`,
        createdWorktree,
        { readOnly: true }
      )
      const session = this.host.getWorkspaceSession(leaf.worktreeId)
      const tab = session?.tabsByWorktree[leaf.worktreeId]?.find((row) => row.id === leaf.tabId)
      // A window-owned RPC split starts in the tab's startup directory.
      await this.launches.checkFreshStart(
        workspace,
        resolveTerminalLaunchCwd(workspace, tab?.startupCwd),
        leaf.tabId,
        {
          command: opts.command,
          shellOverride: tab?.shellOverride
        }
      )
    }
    const newLeafId = randomUUID()
    const split = { tabId: leaf.tabId, paneRuntimeId: leaf.paneRuntimeId }
    this.rendererSplits.record(newLeafId, split)
    this.host.getNotifier()?.splitTerminal(leaf.tabId, leaf.paneRuntimeId, {
      direction,
      command: opts.command,
      ...(opts.terminalImageViewerSupported !== undefined ? { env: opts.env } : {}),
      worktreeId: leaf.worktreeId,
      sourceLeafId: leaf.leafId,
      equalize: opts.equalize,
      telemetrySource: opts.telemetrySource,
      newLeafId,
      ...(opts.activate === false ? { activate: false } : {})
    })
    return await this.awaitRendererSplit(split, newLeafId)
  }

  private async awaitRendererSplit(
    split: RendererSplit,
    leafId: string
  ): Promise<RuntimeTerminalSplit> {
    const handle = await this.paneWaits.waitForPaneHandle(split.tabId, leafId)
    return { handle, tabId: split.tabId, paneRuntimeId: split.paneRuntimeId, leafId }
  }
}
