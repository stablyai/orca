import { physicalWorkspaceOf } from '../../../../shared/workspace/identity/person-workspace-key'
import { inheritParentSessionFromSource } from '../ownership/terminal-parent-session'
import { OrcaRuntimeWithSplitTerminal } from './terminal-split'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import type { TerminalPaneSplitSource } from '../../../../shared/feature-education/feature-education-telemetry'
import type { RuntimeTerminalSplit } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import { makePaneKey, parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import {
  recordPtySurface,
  spawnSurfaceClaimSequence
} from '../surface/pty-recorded-surface-topology'
import { randomUUID } from 'node:crypto'
import { teammateTerminalStart } from '../../session-tabs/person/teammate-workspace-surfaces'
import { runtimeSplitPlacement } from '../layout/runtime-terminal-spawn-placement'
import { ownerSurfacing } from './terminal-presentation'
import type { Worktree } from '../../../../shared/worktree/types'
import { spawnInAdmittedPane, withdrawRuntimePane } from './runtime-pane-admission'
import { UNMEASURED_PTY_SIZE } from '../../../ipc/pty/delivery/pty-first-size'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { resolveLaunchCommandPaneAgent } from './runtime-agent-launch-resolution'
import { recordFreshLaunch } from './launch-evidence'
import { awaitTerminalLaunchPaint } from '../input/terminal-command-paint-record'
import type { TerminalCreateOptions } from './terminal-create-options'
import { windowOwns } from '../../session-tabs/person/person-workspace-target'
// Rejected splits need only a quick teardown verdict before fallback kill; unreachable hosts must not stall rejection.
const REJECTED_SPLIT_PTY_STOP_TIMEOUT_MS = 2_000

export type TerminalSplitOptions = Pick<TerminalCreateOptions, 'terminalImageViewerSupported'> & {
  direction?: 'horizontal' | 'vertical'
  command?: string
  env?: Record<string, string>
  envToDelete?: string[]
  activate?: boolean
  // Why: same split as createTerminal — adopt the pane without revealing its
  // workspace, for splits the user never asked to see.
  surfaceOwner?: false
  telemetrySource?: TerminalPaneSplitSource
  /** The user's own act (a CLI or window split); without it a stopped WSL distro holds the start. */
  wslUserAct?: true
  /** The new terminal's handle, drawn by a caller that must know it before the process starts. */
  preAllocatedHandle?: string
}

export abstract class OrcaRuntimeWithSplitPtyBackedTerminal extends OrcaRuntimeWithSplitTerminal {
  protected async splitPtyBackedTerminal(
    pty: RuntimePtyWorktreeRecord,
    opts: TerminalSplitOptions = {},
    createdWorktree?: Worktree
  ): Promise<RuntimeTerminalSplit> {
    if (!this.ptyController?.spawn) {
      throw new Error('runtime_unavailable')
    }
    if (!pty.connected) {
      throw new Error('terminal_exited')
    }
    const recorded = this.paneOfPty(pty)
    const parsedPaneKey = parsePaneKey(recorded.paneKey ?? '')
    const parentTabId = recorded.tabId?.trim()
    if (!parentTabId || !parsedPaneKey) {
      throw new Error('terminal_handle_stale')
    }
    const direction = opts.direction ?? 'horizontal'
    // A teammate's terminal splits in their own workspace; it runs in the Home, as its source does.
    const list = pty.worktreeId
    const workspace = await this.resolveTerminalWorkspaceLaunchScope(
      `id:${physicalWorkspaceOf(pty.worktreeId)}`,
      createdWorktree,
      { wslUserAct: opts.wslUserAct === true }
    )
    const sourceAuthority = this.resolveTerminalSplitSourceAuthority(
      list,
      parentTabId,
      parsedPaneKey.leafId,
      pty.ptyId
    )
    if (!sourceAuthority) {
      throw new Error('terminal_split_source_not_found')
    }
    const sourceIncarnationId =
      sourceAuthority.liveIncarnationId ?? sourceAuthority.persistedIncarnationId
    const leafId = randomUUID()
    const preAllocatedHandle = opts.preAllocatedHandle ?? this.createPreAllocatedTerminalHandle()
    const paneKey = makePaneKey(parentTabId, leafId)
    const splitArgs: Parameters<typeof spawnInAdmittedPane>[2] = {
      // A window-owned split has no size of its own until the window lays it out.
      ...(ORCA_LAYOUT_OWNER_IS_MAIN
        ? this.firstPaneSize({ workspaceId: workspace.id, tabId: parentTabId, leafId })
        : UNMEASURED_PTY_SIZE),
      cwd: workspace.path,
      command: opts.command,
      commandDelivery: 'provider',
      env: this.buildTerminalWorkspaceEnv(
        workspace,
        // A split is a plain shell: it takes the host's account pointer, as every create does.
        {
          ...(workspace.connectionId ? {} : this.accounts.hostLaunchEnvFor(null)),
          ...opts.env
        }
      ),
      envToDelete: opts.envToDelete,
      connectionId: workspace.connectionId,
      worktreeId: list,
      resolvedWorkspace: workspace,
      ...(opts.wslUserAct ? { wslUserAct: true } : {}),
      preAllocatedHandle,
      tabId: parentTabId,
      leafId,
      persistHostSessionBinding: true,
      ...teammateTerminalStart(list),
      placement: runtimeSplitPlacement(parsedPaneKey.leafId, direction),
      // Layout-owner build: views mounting the pane from main's frame attach, never spawn.
      ...this.paneStartStatusArgs({}),
      ...(sourceAuthority.persisted
        ? {
            expectedSourceBinding: {
              ...(sourceAuthority.persistedWorktreeId
                ? { worktreeId: sourceAuthority.persistedWorktreeId }
                : {}),
              tabId: parentTabId,
              leafId: parsedPaneKey.leafId,
              ptyId: pty.ptyId,
              // Persisted maps cannot match live-only incarnations; revalidateSourceAuthority fences those separately.
              ...(sourceAuthority.persistedIncarnationId
                ? { incarnationId: sourceAuthority.persistedIncarnationId }
                : {})
            }
          }
        : {})
    }
    const controller = this.ptyController
    const result = await spawnInAdmittedPane(this.store, controller, splitArgs)
    this.registerPreAllocatedHandleForPty(result.id, preAllocatedHandle)
    if (result.wslDistro) {
      this.preparePtyExecutionContext(result.id, result.wslDistro)
    }
    this.registerPty(result.id, list, workspace.connectionId)
    const createdPty = this.getOrCreatePtyWorktreeRecord(result.id)
    if (createdPty) {
      recordPtySurface(
        this.terminalIdentity,
        createdPty,
        parentTabId,
        paneKey,
        spawnSurfaceClaimSequence(this.graphSequence)
      )
      createdPty.runtimeSessionOwned = pty.runtimeSessionOwned
      inheritParentSessionFromSource(
        createdPty,
        pty,
        this.getWorkspaceSessionForWorktree(list),
        list,
        parentTabId
      )
      createdPty.launchCommandAgent = resolveLaunchCommandPaneAgent(opts.command)
      if (!result.isReattach) {
        recordFreshLaunch(createdPty)
        awaitTerminalLaunchPaint(createdPty, opts.command)
      }
      this.watchLaunchComposer(result.id, createdPty.launchCommandAgent)
      this.setPairedRendererSessionOwnership(
        createdPty.ptyId,
        this.pairedRendererSessionOwnedPtyIds.has(pty.ptyId)
      )
    }

    // A teammate's own terminal splits in their workspace alone, which no window shows.
    const windowShowsSource = windowOwns(pty.worktreeId)
    const revealSplit = async (): Promise<void> => {
      if (!windowShowsSource) {
        return
      }
      await this.notifier?.revealTerminalSession?.(workspace.id, {
        ptyId: result.id,
        title: null,
        activate: opts.activate !== false,
        ...(opts.activate === false ? { presentation: 'background' } : {}),
        ...ownerSurfacing(opts.surfaceOwner !== false),
        tabId: parentTabId,
        leafId,
        splitFromLeafId: parsedPaneKey.leafId,
        splitDirection: direction,
        splitTelemetrySource: opts.telemetrySource
      })
    }

    try {
      const revalidateSourceAuthority = (): void => {
        const current = this.resolveTerminalSplitSourceAuthority(
          list,
          parentTabId,
          parsedPaneKey.leafId,
          pty.ptyId
        )
        if (
          !current ||
          (sourceAuthority.persisted && !current.persisted) ||
          (sourceIncarnationId !== null &&
            (current.liveIncarnationId ?? current.persistedIncarnationId) !== sourceIncarnationId)
        ) {
          throw new Error('terminal_split_source_not_found')
        }
      }
      revalidateSourceAuthority()
      // No window shows a teammate's own workspace.
      if (!sourceAuthority.persisted && windowOwns(list)) {
        await revealSplit()
        // Retirement emits a non-final pane exit and unmounts only the new pane; closing by tabId would also drop the source sibling.
        revalidateSourceAuthority()
      }
      if (createdPty) {
        this.publishPtyBackedMobileSessionTerminal(list, createdPty, {
          tabId: parentTabId,
          leafId,
          title: null,
          activate: opts.activate !== false,
          split: { splitFromLeafId: parsedPaneKey.leafId, direction }
        })
      }
    } catch (error) {
      this.setPairedRendererSessionOwnership(result.id, false)
      let stopped = false
      try {
        stopped =
          (await this.ptyController.stopAndWait?.(result.id, {
            deadlineMs: Date.now() + REJECTED_SPLIT_PTY_STOP_TIMEOUT_MS
          })) ?? false
      } catch {
        // Best-effort fallback below preserves the original split authority error.
      }
      if (!stopped) {
        try {
          this.ptyController.kill(result.id)
        } catch {
          // Best-effort cleanup; retirement below still runs and the original error still throws.
        }
      }
      try {
        this.ptyController.retireRejectedPty?.(result.id, stopped, result.incarnationId)
      } catch {
        // Best-effort cleanup; preserve the original split authority error.
      }
      await withdrawRuntimePane(this.store, splitArgs)
      throw error
    }
    const committedSourceAuthority = sourceAuthority.persisted
      ? this.resolveTerminalSplitSourceAuthority(
          workspace.id,
          parentTabId,
          parsedPaneKey.leafId,
          pty.ptyId
        )
      : null
    if (committedSourceAuthority?.persisted && !committedSourceAuthority.rendererRunsOtherPty) {
      // Reveal only projects an already durable main commit; failure cannot undo it, and lagging window graphs cannot gate it (STA-9417).
      void revealSplit().catch(() => undefined)
    }

    return {
      handle: this.issuePtyHandle(createdPty ?? pty),
      tabId: parentTabId,
      paneRuntimeId: -1,
      leafId
    }
  }
}
