import {
  admitPairedCreateColors,
  getTerminalViewerColors
} from '../view/terminal-view-attribute-store'
import { floatingCreateCwd } from '../../../workspaces/paths/floating-workspace-directory'
import { resolveTerminalPresentation } from './terminal-presentation'
import { tabListOfPty } from '../../session-tabs/person/person-workspace-target'
import { inCallerTabGroup } from './caller-pane-placement'
import { heldTerminalCreate } from '../../session-tabs/person/teammate-workspace-surfaces'
import { resolveTerminalStartupCwd } from '#shared/shell/launch/terminal-startup-cwd'
import {
  allocateTerminalPaneIdentity,
  materializedStablePaneReply
} from '../identity/runtime-terminal-pane-identity'
import { migratedPaneRestoreHint } from '../recovery/migrated-pane-restore-cwd'
import { createIdempotentCallback } from './pty-spawn-commit-callback'
import { agentLaunchTokenFor, withAgentLaunchToken } from '../../../agent-launch/agent-launch-token'
import { randomUUID } from 'node:crypto'
import { terminalCreateTeamAllocation } from './terminal-create-team-allocation'
import { SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV } from '#shared/agent-launch/startup/setup-agent-sequencing'
import { assertCallerConnected, terminalSpawnOptions } from './terminal-spawn-options'
import { spawnInAdmittedPane } from './runtime-pane-admission'
import { mergeTerminalEnvDeletionKeys } from './runtime-agent-launch-resolution'
import { awaitedAgentTabPlacement } from './awaited-agent-tab-placement'
import { resolveTerminalLaunchResult, terminalLaunchPublicFacts } from './terminal-launch-result'
import { makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { revealCreatedTerminal } from './terminal-create-reveal'
import type { TerminalCreationHost, TerminalCreationStarts } from './terminal-creation-contract'
import {
  resolveTerminalCreateScope,
  type TerminalWorkspaceCreationEvidence
} from './terminal-workspace-launch-target'
import {
  CheckoutIdentityChangedError,
  verifyCheckoutIdentity
} from '../../orchestration/workers/checkout-identity'
import type { TerminalCreateOptions } from './terminal-create-options'
import type { RuntimeTerminalCreate } from '#shared/terminal/runtime/runtime-terminal-create-contract'
import type { PaneSpawnOperation } from '../../../ipc/pty/pane/pane-spawn-operation'

/** Starts a new terminal in main, or adopts the one its pane already runs. */
export class TerminalCreation {
  constructor(
    private readonly host: TerminalCreationHost,
    private readonly starts: TerminalCreationStarts
  ) {}

  async create(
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
      opts.terminalViewAttributes,
      opts.colorDevice
    )
    const presentation = resolveTerminalPresentation(opts)
    // Why: this process starts every terminal it can place, so a slow window only delays showing
    // it; a window-made create that timed out here still ran later, and a retry duplicated it.
    if (selector !== undefined) {
      const ptyController = this.host.getPtyController()
      if (!ptyController?.spawn) {
        throw new Error('runtime_unavailable')
      }
      const workspace = await resolveTerminalCreateScope(
        this.host.resolveLaunchScope,
        selector,
        opts.expectedCheckout ? { ...opts, materializePushTarget: false } : opts,
        evidence
      )
      assertExpectedScope(workspace, opts.expectedCheckout)
      const agentOpts = await this.starts.launches.resolveCreateOptions(workspace, {
        ...opts,
        cwd: floatingCreateCwd(this.host.getStore(), workspace, opts.cwd)
      })
      // The workspace it is filed under: a teammate's own for theirs, else the one it runs in.
      const list = tabListOfPty({ worktreeId: workspace.id, holder: agentOpts.holder })
      const saved = this.host.getWorkspaceSession(list)
      const launchOpts = inCallerTabGroup(saved, list, heldTerminalCreate({ id: list }, agentOpts))
      const launchStart = this.starts.launchRecords.startNow()
      let cwd = resolveTerminalStartupCwd(workspace.path, launchOpts.cwd) ?? workspace.path
      // The window's latest published active group is where its reveal places the tab.
      const groupId =
        launchOpts.targetGroupId ??
        this.host.getShownGroupId(list) ??
        saved?.activeGroupIdByWorktree?.[list]
      const initialSize = this.starts.inputs.firstPaneSize({
        workspaceId: list,
        tabId: opts.tabId,
        leafId: opts.leafId,
        groupId,
        initialSize: opts.initialSize
      })
      let { tabId, leafId, paneKey } = allocateTerminalPaneIdentity(launchOpts)
      let preAllocatedHandle =
        launchOpts.preAllocatedHandle ?? this.host.handleForPaneSpawn(paneKey)
      const hint = migratedPaneRestoreHint(this.host.getStore(), workspace, paneKey)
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
      const teamAllocation = terminalCreateTeamAllocation(this.starts.agentTeams)
      let effectiveLaunchConfig = launchOpts.launchConfig
      let result!: Awaited<ReturnType<NonNullable<typeof ptyController.spawn>>>
      const spawnFresh = async (operation: PaneSpawnOperation) => {
        await this.starts.launches.checkFreshStart(workspace, cwd, tabId, launchOpts, opts)
        const baseEnv = withAgentLaunchToken(launchOpts.env, launchToken)
        const agentTeams = await teamAllocation
          .prepare(
            {
              launchConfig: launchOpts.launchConfig,
              command: launchOpts.command,
              claudeAgentTeamsSourceCommand: launchOpts.claudeAgentTeamsSourceCommand,
              claudeAgentTeamsMode: this.host.getStore()?.getSettings?.().claudeAgentTeamsMode,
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
        const env = this.starts.inputs.workspaceEnv(
          workspace,
          sequencedStartupCommand
            ? { ...baseEnv, [SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV]: sequencedStartupCommand }
            : baseEnv,
          agentTeamsPlan?.env
        )
        assertCallerConnected(launchOpts.signal)
        const refreshedWorkspace = opts.expectedCheckout
          ? await reverifyExpectedScope(
              this.host.resolveLaunchScope,
              selector,
              opts,
              evidence,
              workspace,
              releaseStablePaneCreate
            )
          : workspace
        try {
          launchOpts.onPtySpawnDispatched?.({
            launchConfig: effectiveLaunchConfig,
            launchAgent: launchOpts.launchAgent
          })
          result = await spawnInAdmittedPane(this.host.getStore(), ptyController, {
            ...initialSize,
            cwd,
            command: sequencedStartupCommand
              ? launchOpts.command
              : (agentTeamsPlan?.command ?? launchOpts.command),
            launchAgent: launchOpts.launchAgent,
            ...(launchOpts.trustWorktreeId ? { trustWorktreeId: launchOpts.trustWorktreeId } : {}),
            launchConfig: effectiveLaunchConfig,
            ...(launchOpts.appliedSessionOptions
              ? { appliedSessionOptions: launchOpts.appliedSessionOptions }
              : {}),
            ...(launchToken ? { launchToken } : {}),
            commandDelivery: 'provider',
            startupCommandDelivery: launchOpts.startupCommandDelivery,
            ...(launchOpts.userWroteCommand ? { userWroteCommand: true } : {}),
            env,
            envToDelete: mergeTerminalEnvDeletionKeys(
              launchOpts.envToDelete,
              agentTeamsPlan?.envToDelete
            ),
            resumeProviderSession: launchOpts.resumeProviderSession,
            ...(launchOpts.resumeOrigin ? { resumeOrigin: launchOpts.resumeOrigin } : {}),
            telemetry: launchOpts.telemetry,
            connectionId: refreshedWorkspace.connectionId,
            worktreeId: list,
            resolvedWorkspace: refreshedWorkspace,
            preAllocatedHandle,
            tabId,
            leafId,
            ...terminalSpawnOptions({
              launchOpts: opts.expectedCheckout
                ? { ...launchOpts, expectedCheckout: opts.expectedCheckout }
                : launchOpts,
              workspace: refreshedWorkspace,
              preAllocatedHandle,
              tabId,
              leafId,
              terminalColorQueryReplies: getTerminalViewerColors(),
              launcherSpawnArgs,
              commit,
              operation
            }),
            ...awaitedAgentTabPlacement(
              this.starts.workspacesAwaitingAgentTab,
              list,
              saved,
              launchOpts
            ),
            ...this.starts.paneStarts.spawnArgs(launchOpts)
          })
        } finally {
          releaseStablePaneCreate?.()
        }
        return result
      }
      try {
        // A pane moved from another host reopens where it last was, until a spawn commits.
        cwd = (await hint.peekCwd(launchOpts.cwd)) ?? cwd
        assertCallerConnected(launchOpts.signal)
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
          Object.assign(result, this.starts.launchRecords.savedResultOf(result.id))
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
          paneKey = makePaneKey(tabId, leafId)
        }
        this.starts.spawned.assertRegistrationAllowed(result)
        // Provider reattachment still needs this runtime's handle and workspace binding.
        if (!result.stablePaneOwner) {
          this.starts.spawned.bind(result, preAllocatedHandle, list, workspace.connectionId, {
            tabId,
            leafId,
            terminalHandle: preAllocatedHandle,
            ...(result.incarnationId ? { incarnationId: result.incarnationId } : {})
          })
        }
        const pty = this.starts.spawned.record(result.id)
        if (pty) {
          this.starts.launchRecords.record(pty, result, launch, launchOpts.command, launchStart)
        }
        const handle = pty ? this.starts.spawned.issueHandle(pty) : preAllocatedHandle
        const executionHostMetadata = this.starts.spawned.executionHostMetadata(result.id)
        const launchIncarnationId = result.incarnationId ?? executionHostMetadata.incarnationId
        if (pty && !launch.adoptedStablePane && launchOpts.deferMobileSessionPublish !== true) {
          this.starts.sessionTabs.publish(list, pty, {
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
          notifier: this.host.getWindowNotifier(list),
          isWindowStarting: () => this.host.isTabWindowStarting(list, tabId),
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
        return this.starts.agentLaunches.deliverFollowup(
          terminal,
          launchOpts,
          launch.adoptedStablePane
        )
      } finally {
        teamAllocation.release()
        releaseStablePaneCreate()
      }
    }
    // The renderer owns this spawn, so this process cannot see when it is requested.
    opts.onPtySpawnDispatched?.()
    return this.host.createInWindow(opts, presentation)
  }
}

function assertExpectedScope(
  workspace: { instanceId?: string | null; createdAt?: number },
  expected: TerminalCreateOptions['expectedCheckout']
): void {
  if (
    expected &&
    verifyCheckoutIdentity({
      recordedInstanceId: expected.recordedInstanceId,
      recordedCreatedAt: expected.recordedCreatedAt,
      workspace
    }) !== 'exact'
  ) {
    throw new CheckoutIdentityChangedError()
  }
}

async function reverifyExpectedScope(
  resolve: TerminalCreationHost['resolveLaunchScope'],
  selector: string,
  opts: TerminalCreateOptions,
  evidence: TerminalWorkspaceCreationEvidence,
  initial: { id: string; connectionId: string | null },
  releaseClaim: () => void
) {
  const refreshed = await resolveTerminalCreateScope(resolve, selector, opts, evidence)
  if (refreshed.id !== initial.id || refreshed.connectionId !== initial.connectionId) {
    releaseClaim()
    throw new CheckoutIdentityChangedError()
  }
  try {
    assertExpectedScope(refreshed, opts.expectedCheckout)
  } catch (error) {
    releaseClaim()
    throw error
  }
  return refreshed
}
