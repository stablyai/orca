import { tabListOfPty } from '../../session-tabs/person/person-workspace-target'
import { heldTerminalCreate } from '../../session-tabs/person/teammate-workspace-surfaces'
import type { TerminalWorkspaceCreationEvidence } from './terminal-workspace-scope'
import {
  recordTerminalLaunchMetadata,
  resolveTerminalLaunchResult,
  terminalLaunchPublicFacts
} from './terminal-launch-result'
import { revealCreatedTerminal } from './terminal-create-reveal'
import { inCallerTabGroup } from './caller-pane-placement'
import type { PaneSpawnOperation } from '../../../ipc/pty/pane/pane-spawn-operation'
import { OrcaRuntimeWithTerminalCreateDeduplication } from './terminal-create-deduplication'
import { type PaneStartArgsOf, spawnInAdmittedPane } from './runtime-pane-admission'
import type { TerminalCreateOptions } from './terminal-create-options'
import type { RuntimeTerminalCreate } from '../../../../shared/terminal/runtime/runtime-terminal-create-contract'
import {
  admitPairedCreateColors,
  getTerminalViewerColors
} from '../view/terminal-view-attribute-store'
import { resolveTerminalPresentation } from './terminal-presentation'
import {
  allocateTerminalPaneIdentity,
  materializedStablePaneReply
} from '../identity/runtime-terminal-pane-identity'
import { randomUUID } from 'node:crypto'
import { SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV } from '../../../../shared/agent-launch/startup/setup-agent-sequencing'
import { mergeTerminalEnvDeletionKeys } from './runtime-agent-launch-resolution'
import { terminalSpawnOptions } from './terminal-spawn-options'
import { createDesktopTerminal } from './orca-runtime-create-terminal-desktop'
import { terminalCreateTeamAllocation } from './terminal-create-team-allocation'
import { createIdempotentCallback } from './pty-spawn-commit-callback'
import { recordPtySurface } from '../surface/pty-recorded-surface-topology'
import { agentLaunchTokenFor, withAgentLaunchToken } from '../../../agent-launch/agent-launch-token'
import { seedPtyLaunchTitle } from './pty-launch-title'
import { migratedPaneRestoreHint } from '../recovery/migrated-pane-restore-cwd'
import * as dependenciesOwner1 from '../../../../shared/workspace-layout/stable-pane-id'
import { applyShellCommandWrapper } from '../../../../shared/shell-command-wrapper'

export abstract class OrcaRuntimeWithCreateTerminal extends OrcaRuntimeWithTerminalCreateDeduplication {
  protected abstract paneStartStatusArgs: PaneStartArgsOf

  async createTerminal(
    selector?: string,
    opts: TerminalCreateOptions = {},
    // Internal creation evidence; RPC and preload callers never supply it.
    ...evidence: TerminalWorkspaceCreationEvidence
  ): Promise<RuntimeTerminalCreate> {
    if (opts.startupAgent && selector === undefined) {
      throw new Error(`startupAgent ${opts.startupAgent} requires a workspace selector.`)
    }
    const launcherSpawnArgs = admitPairedCreateColors(
      opts.terminalColorQueryReplies,
      opts.terminalViewAttributes
    )
    const presentation = resolveTerminalPresentation(opts)
    // Why: this process starts every terminal it can place, so a slow window only delays showing
    // it; a window-made create that timed out here still ran later, and a retry duplicated it.
    if (selector !== undefined) {
      if (!this.ptyController?.spawn) {
        throw new Error('runtime_unavailable')
      }
      const { ptyController } = this
      const workspace = await this.resolveTerminalCreateLaunchScope(selector, opts, ...evidence)
      const agentOpts = await this.resolveAgentTerminalCreateOptions(workspace, opts)
      // The workspace it is filed under: a teammate's own for theirs, else the one it runs in.
      const list = tabListOfPty({ worktreeId: workspace.id, holder: agentOpts.holder })
      const saved = this.getWorkspaceSessionForWorktree(list)
      const resolvedLaunchOpts = heldTerminalCreate({ id: list }, agentOpts)
      const shellCommandWrapper = this.store?.getSettings?.().shellCommandWrapper
      const bareLaunchOpts = {
        ...resolvedLaunchOpts,
        ...(resolvedLaunchOpts.command
          ? {
              claudeAgentTeamsSourceCommand:
                resolvedLaunchOpts.claudeAgentTeamsSourceCommand ?? resolvedLaunchOpts.command
            }
          : {})
      }
      const launchOpts = inCallerTabGroup(saved, list, bareLaunchOpts)
      const launchTitleAt = { sequence: this.nextTitleObservationSequence(), epochMs: Date.now() }
      let cwd = this.resolveWorkspaceTerminalStartupCwd(workspace, launchOpts.cwd) ?? workspace.path
      // The window's latest published active group is where its reveal places the tab.
      const groupId =
        launchOpts.targetGroupId ??
        this.editorOpenGroupFor(list) ??
        this.mobileSessionTabsByWorktree.get(list)?.activeGroupId ??
        saved?.activeGroupIdByWorktree?.[list]
      const initialSize = this.firstPaneSize({
        workspaceId: list,
        tabId: opts.tabId,
        leafId: opts.leafId,
        groupId,
        initialSize: opts.initialSize
      })
      let { tabId, leafId, paneKey } = allocateTerminalPaneIdentity(launchOpts)
      let preAllocatedHandle = launchOpts.preAllocatedHandle ?? this.handleForPaneSpawn(paneKey)
      const hint = migratedPaneRestoreHint(this.store, workspace, paneKey)
      const commit = createIdempotentCallback(hint.consumeThen(launchOpts.onPtySpawnCommitted))
      // Claimed before any await, so a concurrent create of this pane cannot slip in between.
      const claimedStablePaneCreate = ptyController.claimStablePaneCreate?.({
        worktreeId: list,
        connectionId: workspace.connectionId,
        tabId,
        leafId
      })
      const releaseStablePaneCreate = createIdempotentCallback(claimedStablePaneCreate)
      const launchToken = agentLaunchTokenFor(launchOpts, randomUUID)
      const teamAllocation = terminalCreateTeamAllocation(this.claudeAgentTeams)
      let effectiveLaunchConfig = launchOpts.launchConfig
      let result!: Awaited<ReturnType<NonNullable<typeof ptyController.spawn>>>
      const spawnFresh = async (operation: PaneSpawnOperation) => {
        await this.checkFreshTerminalStart(workspace, cwd, tabId, launchOpts, opts)
        const baseEnv = withAgentLaunchToken(launchOpts.env, launchToken)
        const agentTeams = await teamAllocation
          .prepare(
            {
              launchConfig: launchOpts.launchConfig,
              command: launchOpts.command,
              claudeAgentTeamsSourceCommand: launchOpts.claudeAgentTeamsSourceCommand,
              claudeAgentTeamsMode: this.store?.getSettings?.().claudeAgentTeamsMode,
              baseEnv: { ...process.env, ...baseEnv },
              adoptedBeforeLaunch: null
            },
            preAllocatedHandle
          )
          .catch((error: unknown) => {
            releaseStablePaneCreate()
            throw error
          })
        const { plan: agentTeamsPlan, sequencedStartupCommand } = agentTeams
        effectiveLaunchConfig = agentTeams.effectiveLaunchConfig
        const env = this.buildTerminalWorkspaceEnv(
          workspace,
          sequencedStartupCommand
            ? { ...baseEnv, [SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV]: sequencedStartupCommand }
            : baseEnv,
          agentTeamsPlan?.env
        )
        if (launchOpts.signal?.aborted) {
          throw new Error('client_disconnected')
        }
        try {
          launchOpts.onPtySpawnDispatched?.({
            launchConfig: effectiveLaunchConfig,
            launchAgent: launchOpts.launchAgent
          })
          result = await spawnInAdmittedPane(this.store, ptyController, {
            ...initialSize,
            cwd,
            // Why: wrap after teams/sequencing so setup-vs-agent distinction stays real and
            // teammate-enhanced commands still go through the opt-in shell template.
            command: applyShellCommandWrapper(
              shellCommandWrapper,
              sequencedStartupCommand
                ? launchOpts.command
                : (agentTeamsPlan?.command ?? launchOpts.command)
            ),
            launchAgent: launchOpts.launchAgent,
            ...(launchOpts.trustWorktreeId ? { trustWorktreeId: launchOpts.trustWorktreeId } : {}),
            launchConfig: effectiveLaunchConfig,
            ...(launchOpts.appliedSessionOptions
              ? { appliedSessionOptions: launchOpts.appliedSessionOptions }
              : {}),
            ...(launchToken ? { launchToken } : {}),
            commandDelivery: 'provider',
            startupCommandDelivery: launchOpts.startupCommandDelivery,
            env,
            envToDelete: mergeTerminalEnvDeletionKeys(
              launchOpts.envToDelete,
              agentTeamsPlan?.envToDelete
            ),
            resumeProviderSession: launchOpts.resumeProviderSession,
            ...(launchOpts.resumeOrigin ? { resumeOrigin: launchOpts.resumeOrigin } : {}),
            telemetry: launchOpts.telemetry,
            connectionId: workspace.connectionId,
            worktreeId: list,
            resolvedWorkspace: workspace,
            preAllocatedHandle,
            tabId,
            leafId,
            ...terminalSpawnOptions({
              launchOpts,
              workspace,
              preAllocatedHandle,
              tabId,
              leafId,
              terminalColorQueryReplies: getTerminalViewerColors(),
              launcherSpawnArgs,
              commit,
              operation
            }),
            ...this.paneStartStatusArgs(launchOpts)
          })
        } finally {
          releaseStablePaneCreate?.()
        }
        return result
      }
      try {
        // A pane moved from another host reopens where it last was, until a spawn commits.
        cwd = (await hint.peekCwd(launchOpts.cwd)) ?? cwd
        if (launchOpts.signal?.aborted) {
          throw new Error('client_disconnected')
        }
        const adoptedBeforeLaunch = await ptyController.adoptStablePane?.({
          ...initialSize,
          cwd,
          connectionId: workspace.connectionId,
          worktreeId: list,
          preAllocatedHandle,
          tabId,
          leafId,
          spawnFresh,
          onOutcome: (outcome, operation) => {
            claimedStablePaneCreate?.acceptOutcome?.(outcome, operation)
            teamAllocation.acceptOutcome(outcome)
          },
          signal: launchOpts.signal
        })
        if (adoptedBeforeLaunch) {
          result = materializedStablePaneReply(adoptedBeforeLaunch, preAllocatedHandle)
          Object.assign(result, this.getTerminalLaunchResult(result.id))
        } else if (!ptyController.adoptStablePane) {
          result = await spawnFresh({ mustExist: false })
          teamAllocation.acceptFresh(result)
        }
        if (!result.stablePaneOwner) {
          commit()
        }
        hint.consume()
        const savedStartupCwd = result.savedStartupCwd ?? cwd
        // Why here: refused before a handle, snapshot or reveal could pose the live PTY as new.
        const launch = resolveTerminalLaunchResult(result, {
          ...launchOpts,
          launchConfig: effectiveLaunchConfig,
          launchToken
        })
        if (launch.surface) {
          ;({ terminalHandle: preAllocatedHandle, tabId, leafId } = launch.surface)
          paneKey = dependenciesOwner1.makePaneKey(tabId, leafId)
        }
        this.assertCreatedPtyRegistrationAllowed(result)
        // Provider reattachment still needs this runtime's handle and workspace binding.
        if (!result.stablePaneOwner) {
          this.registerPreAllocatedHandleForPty(result.id, preAllocatedHandle)
          if (result.wslDistro) {
            this.preparePtyExecutionContext(result.id, result.wslDistro)
          }
          this.registerPty(result.id, list, workspace.connectionId, {
            tabId,
            leafId,
            terminalHandle: preAllocatedHandle,
            ...(result.incarnationId ? { incarnationId: result.incarnationId } : {})
          })
        }
        const pty = this.getOrCreatePtyWorktreeRecord(result.id)
        if (pty) {
          pty.runtimeSessionOwned = true
          const id = this.terminalIdentity
          const launched = recordTerminalLaunchMetadata(pty, result, launch, launchOpts.command, id)
          if (!launch.adoptedStablePane) {
            seedPtyLaunchTitle(pty, launch.effectiveTitle, launchTitleAt, (title, at) =>
              this.setPtyManagementTitleFromObservedTitle(pty, title, at)
            )
            this.rememberSavedTerminalLaunchResult(result.id, result)
          }
          this.watchLaunchedAgent(pty, launched)
          recordPtySurface(id, pty)
        }
        const handle = pty ? this.issuePtyHandle(pty) : preAllocatedHandle
        const executionHostMetadata = this.getPtyExecutionHostMetadata(result.id)
        const launchIncarnationId = result.incarnationId ?? executionHostMetadata.incarnationId
        if (pty && !launch.adoptedStablePane && launchOpts.deferMobileSessionPublish !== true) {
          this.publishPtyBackedMobileSessionTerminal(list, pty, {
            tabId,
            leafId,
            title: launch.effectiveTitle ?? null,
            activate: presentation === 'focused',
            selectIfNoActiveTab: presentation !== 'background',
            ...(launch.effectiveViewMode ? { viewMode: launch.effectiveViewMode } : {}),
            ...(savedStartupCwd !== workspace.path ? { startupCwd: savedStartupCwd } : {})
          })
        }
        const { surface, warning } = await revealCreatedTerminal({
          notifier: this.windowNotifierFor(list),
          workspace,
          ptyId: result.id,
          handle,
          cwd: savedStartupCwd,
          launchOpts: {
            ...launchOpts,
            title: launch.effectiveTitle?.trim() || pty?.title || undefined,
            launchAgent: pty?.launchAgent ?? undefined,
            viewMode: launch.effectiveViewMode
          },
          effectiveLaunchConfig: pty?.launchConfig ?? undefined,
          launchToken: pty?.launchToken ?? undefined,
          adoptedStablePane: launch.adoptedStablePane,
          presentation,
          opts,
          tabId,
          leafId
        })
        const terminal: RuntimeTerminalCreate = {
          ...terminalLaunchPublicFacts(result, launch.adoptedStablePane, pty),
          ...executionHostMetadata,
          handle,
          ...(launchIncarnationId ? { incarnationId: launchIncarnationId } : {}),
          savedStartupCwd,
          tabId,
          paneKey,
          ptyId: result.id,
          worktreeId: workspace.id,
          title: launch.effectiveTitle?.trim() || pty?.title || null,
          surface,
          ...(result.startupCwdFallback ? { startupCwdFallback: result.startupCwdFallback } : {}),
          ...(warning ? { warning } : {})
        }
        return this.deliverTerminalStartupFollowup(terminal, launchOpts, launch.adoptedStablePane)
      } finally {
        teamAllocation.release()
        releaseStablePaneCreate()
      }
    }
    // The renderer owns this spawn, so this process cannot see when it is requested.
    opts.onPtySpawnDispatched?.()
    return createDesktopTerminal(this, opts, presentation)
  }
}
