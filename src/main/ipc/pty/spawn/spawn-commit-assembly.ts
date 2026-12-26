import type { CodexResumeLaunch } from '../../../pty/host-env/codex-resume'
import { readTerminalStartFailure } from '#shared/terminal/pty/lifecycle/terminal-start-failure'
import type { PtySpawnSizeSeed } from '../../../pty/delivery/spawn-size-seed'
import { makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { isValidTerminalTabId } from '#shared/workspace-layout/terminal-surfaces/terminal-tab-id'
import type { AgentSessionClaimedSpawnResult } from '#shared/agent-session/lifecycle/operations/agent-session-host-authority'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { Store } from '../../../persistence/loading-store/store'
import type { PtyBindingSourceExpectation } from '../../../persistence/loading-store/terminal-bindings/pty-binding-refusals'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import type { PtyRegistrationClaim } from '../../../runtime/terminal/records/runtime-terminal-state-records'
import { markNativeWindowsConptyPty } from '../../../runtime/terminal/output/terminal-model-query-authority'
import type { IPtyProvider, PtySpawnOptions } from '../../../providers/pty/provider-contract'
import type { PtySpawnResult } from '../../../providers/pty/spawn-result'
import type {
  CodexPaneAccountRecord,
  CodexPaneHomeRoute
} from '../../../codex/configuration/homes/codex-pane-account-registry-types'
import type { CodexAccountSelectionTarget } from '#shared/agent-accounts/codex/codex-selection-lane'
import type { PtySpawnTiming } from '../../../pty/spawn/pty-spawn-timing'
import type { TerminalMcpPaneLaunch } from '../../../mcp-servers/terminal/terminal-mcp-launch'
import type { CodexHomePtySpawnedLifecycleArgs } from '../../../pty/host-env/types'
import {
  codexReattachedHomeRouteField,
  shouldSkipCodexHomeEnvForWindowsShell
} from '../../../pty/host-env/codex-home'
import { commitAttachedPtySize } from '../../../pty/delivery/attached-pty-size'
import { seedTerminalRestoreRecordsFromSpawnResult } from '../pane/agent-session-owners'
import {
  admitProviderReattachLaunchIdentity,
  reattachLaunchBinding,
  type admitRendererAgentLaunchAuthority
} from '../pane/launch-authority'
import type { ReplacedPaneOwner } from '../pane/replaced-pane-owner'
import { admitPtySpawnOwnership, registerPersistedPtySpawn } from '../pane/spawn-registration'
import type { PtySpawnOutcome } from './spawn-outcome'
import type { StablePaneOwner } from '../pane/stable-owner'
import { seedHeadlessTerminalFromSpawnResult } from '../pane/terminal-spawn-restore'
import type { RuntimePtySpawnArgs } from '../runtime/spawn-state'
import { reportRuntimeResumeOutcome } from '../runtime/spawn-commit-response'
import { savePtySpawnPaneBinding, type PtySpawnPaneBinding } from './spawn-commit-binding'
import { publishCommittedPtySpawn, type PtySpawnPaneKeyAliases } from './spawn-commit-publication'

export type PtySpawnCommitState = {
  deps: {
    runtime?: OrcaRuntimeService
    getSettings?: () => GlobalSettings | undefined
    options?: { onCodexHomePtySpawned?: (args: CodexHomePtySpawnedLifecycleArgs) => void }
    sendPtySpawnedToRenderer: (id: string) => void
    transitionSpawnHiddenRendererPtyDeliveryState?: (id: string, hidden: boolean) => void
    syncPtyBackgroundedDelivery?: (id: string, caller: string) => void
  }
  args: Pick<
    RuntimePtySpawnArgs,
    | 'cols'
    | 'rows'
    | 'connectionId'
    | 'worktreeId'
    | 'tabId'
    | 'launchAgent'
    | 'resumeProviderSession'
    | 'onResumeOutcome'
    | 'telemetry'
  >
  result: PtySpawnResult
  provider: IPtyProvider
  cwd: string | undefined
  metadataLeafId: string | null
  pendingRegistrationClaim?: PtyRegistrationClaim
  pendingRegistrationPtyId: string | null
  effectiveSessionAppId: string | undefined
  stablePaneOwner: StablePaneOwner | null
  provisionalPtySize: PtySpawnSizeSeed | undefined
  isDaemonHostSpawn: boolean
  codexResumeLaunch?: CodexResumeLaunch
  codexResumeUnavailable?: boolean
  selectedCodexHomePath: string | null
  codexLaunchAccount: CodexPaneAccountRecord | null
  /** As handed to the provider, after every edit. */
  spawnOptions: Pick<PtySpawnOptions, 'env' | 'envToDelete'>
  codexSelectionTarget: CodexAccountSelectionTarget
  codexHomeLaunchStartedAt: Date | undefined
  codexHomeLaunchStartedSequence: number | undefined
  /** Before the provider started anything, so no output of this spawn's process predates it. */
  spawnRequestedAt?: number
  reattachedCodexHomeRoutes: Map<string, CodexPaneHomeRoute | null>
  launchCommand: string | undefined
  terminalMcp?: TerminalMcpPaneLaunch | null
  preSpawnHiddenMarkId: string | null
  replacedPaneOwner?: ReplacedPaneOwner | null
  agentTeamsLeaderHandle?: string | null
  antigravityLaunchAccountId?: string
  antigravityLaunchSelectionRevision?: number
}

/** Process facts for the common commit; hidden delivery remains transport-owned. */
export type PtySpawnCommitInput = {
  state: PtySpawnCommitState
  nativeWindowsConptySpawn: boolean
  /** Pane key the headless model seeds under. */
  seedPaneKey: string | null
  paneBinding?: PtySpawnPaneBinding
  expectedSourceBinding?: PtyBindingSourceExpectation
  /** A live agent session the host claimed instead of starting one. */
  adoptedAgentSession?: AgentSessionClaimedSpawnResult
  registration: {
    store: Store | undefined
    worktreeId: string | null | undefined
    shellOverride: string | undefined
    rendererLaunchAuthority: ReturnType<typeof admitRendererAgentLaunchAuthority>
    /** The agent a fresh spawn's launch command starts; null for reattaches, adoptions and shells. */
    launchedAgent: TuiAgent | null
    launchHasMoreSteps?: boolean
    /** Neither a reattach nor an adoption of a live pane's process. */
    freshSpawn: boolean
  }
  preAllocatedHandle: string | null | undefined
  spawnTiming?: PtySpawnTiming
  /** Validated pane key; serializer readiness, aliases and resume identity read it. */
  paneKey: string | null
  paneKeyAliases?: PtySpawnPaneKeyAliases
  resumeArgvDropped: boolean
  /** TEMPORARY (rows 14–18): window reports base env, host assembled env; launch-env follow-up. */
  codexLaunchEnv: Record<string, string> | undefined
  initiallyHidden: boolean
  /** TEMPORARY: renderer marks refresh here, host marks after commit; terminal-transport follow-up. */
  hiddenDelivery: 'renderer-scoped' | 'runtime-owned'
  response: PtySpawnOutcome['result']
}

/** The one commit for a freshly started process, run inside the prompt-intent wrapper. */
export async function commitPtySpawn(input: PtySpawnCommitInput): Promise<PtySpawnOutcome> {
  const { state } = input
  const { result } = state
  const runtime = state.deps.runtime
  admitPtySpawnOwnership(runtime?.parts.registry, result)
  if (input.nativeWindowsConptySpawn) {
    markNativeWindowsConptyPty(result.id)
  }
  // Seed before the first disk await so live output appends to the restored history.
  seedHeadlessTerminalFromSpawnResult(runtime?.parts.screens, result)
  seedTerminalRestoreRecordsFromSpawnResult(runtime, result)
  const providerReattachLaunchIdentity = admitProviderReattachLaunchIdentity(result)
  if (input.adoptedAgentSession) {
    return commitAdoptedAgentSession(
      input,
      input.adoptedAgentSession,
      providerReattachLaunchIdentity
    )
  }
  if (state.args.tabId && state.metadataLeafId) {
    runtime?.parts.records.continueSavedPaneLineCursors(
      result.id,
      state.args.tabId,
      state.metadataLeafId
    )
  }
  reportRuntimeResumeOutcome({
    args: state.args,
    result,
    codexResumeUnavailable: state.codexResumeUnavailable,
    codexResumeArgvDropped: input.resumeArgvDropped
  })
  if (
    input.preAllocatedHandle &&
    !result.isReattach &&
    !state.stablePaneOwner?.handle &&
    runtime?.parts.resume.sleptAgents.isHandleTaken(input.preAllocatedHandle) === false
  ) {
    // Saving the binding shows the pane, so a reader would issue it a handle that registration replaces.
    // A name already in use waits for the save: a discarded process must not end its Dispatch.
    runtime.parts.records.registerPreAllocatedHandleForPty(result.id, input.preAllocatedHandle)
  }
  if (input.paneBinding) {
    // A command can exit while its binding saves: its run must already read as this fresh start.
    // Publication records it again; the same incarnation makes that a no-op.
    if (result.incarnationId) {
      runtime?.parts.records.noteTerminalSpawnCommit(
        { ...result, spawnRequestedAt: state.spawnRequestedAt },
        input.expectedSourceBinding
      )
      if (!state.stablePaneOwner) {
        runtime?.parts.records.noteTerminalSpawnCommand(result.id, state.launchCommand)
      }
    }
    await savePtySpawnPaneBinding(state, input.paneBinding, state.args.connectionId)
  }
  const { registration } = input
  if (registration.worktreeId) {
    const tabId = state.args.tabId
    const rejectedRegistration = registerPersistedPtySpawn(
      runtime,
      registration.store,
      state.pendingRegistrationClaim,
      result,
      result.id,
      registration.worktreeId,
      null,
      // Validate pane identity so throttled mobile creation retains its live PTY surface (#7587).
      typeof tabId === 'string' &&
        isValidTerminalTabId(tabId) &&
        tabId.length <= 512 &&
        state.metadataLeafId !== null
        ? {
            tabId,
            leafId: state.metadataLeafId,
            ...(input.preAllocatedHandle ? { terminalHandle: input.preAllocatedHandle } : {}),
            ...(result.incarnationId ? { incarnationId: result.incarnationId } : {}),
            ...(registration.rendererLaunchAuthority
              ? { agentLaunchAuthority: registration.rendererLaunchAuthority }
              : {}),
            ...(registration.launchedAgent ? { launchedAgent: registration.launchedAgent } : {}),
            ...(registration.launchHasMoreSteps ? { launchHasMoreSteps: true } : {}),
            ...(providerReattachLaunchIdentity ? { providerReattachLaunchIdentity } : {}),
            ...(registration.freshSpawn ? { freshSpawn: true as const } : {}),
            ...reattachLaunchBinding(result)
          }
        : undefined,
      shouldSkipCodexHomeEnvForWindowsShell(registration.shellOverride, state.cwd)
    )
    if (rejectedRegistration) {
      let terminalStartFailure
      await rejectedRegistration.catch((error: unknown) => {
        if (!(error instanceof Error) || error.message !== 'agent_session_exited_during_start') {
          throw error
        }
        terminalStartFailure = readTerminalStartFailure(error)
      })
      runtime?.parts.registry.cancelPendingPtyRegistration(
        result.id,
        result.incarnationId,
        state.pendingRegistrationClaim
      )
      state.pendingRegistrationPtyId = null
      return {
        kind: 'registration-exited',
        result: input.response,
        ...(terminalStartFailure ? { terminalStartFailure } : {})
      }
    }
  } else if (state.pendingRegistrationPtyId) {
    runtime?.parts.registry.cancelPendingPtyRegistration(
      state.pendingRegistrationPtyId,
      result.incarnationId,
      state.pendingRegistrationClaim
    )
    state.pendingRegistrationPtyId = null
  }
  return publishCommittedPtySpawn(input)
}

/** An adopted claim attaches to a live owner: it publishes the owner's surface, not a new pane. */
async function commitAdoptedAgentSession(
  input: PtySpawnCommitInput,
  adopted: AgentSessionClaimedSpawnResult,
  providerReattachLaunchIdentity: ReturnType<typeof admitProviderReattachLaunchIdentity>
): Promise<PtySpawnOutcome> {
  const { state } = input
  const { result } = state
  const runtime = state.deps.runtime
  // Adoption proves attach even without the reply flag; size commit and joiners must agree.
  const adoptedResult = { ...result, isReattach: true }
  const { surface } = adopted.owner
  const rejectedRegistration = registerPersistedPtySpawn(
    runtime,
    input.registration.store,
    state.pendingRegistrationClaim,
    adoptedResult,
    result.id,
    surface.worktreeId,
    null,
    {
      tabId: surface.tabId,
      leafId: surface.leafId,
      terminalHandle: surface.terminalHandle,
      ...(result.incarnationId ? { incarnationId: result.incarnationId } : {}),
      ...(providerReattachLaunchIdentity ? { providerReattachLaunchIdentity } : {}),
      ...reattachLaunchBinding(adoptedResult)
    }
  )
  if (rejectedRegistration) {
    return rejectedRegistration
  }
  runtime?.parts.records.noteTerminalSpawnCommit(result, input.expectedSourceBinding)
  runtime?.parts.records.registerPreAllocatedHandleForPty(result.id, surface.terminalHandle)
  state.deps.options?.onCodexHomePtySpawned?.({
    id: result.id,
    codexHomePath: state.selectedCodexHomePath,
    reattached: true,
    startedAt: state.codexHomeLaunchStartedAt,
    startedSequence: state.codexHomeLaunchStartedSequence,
    ...codexReattachedHomeRouteField(state.reattachedCodexHomeRoutes, result.id, true),
    ...(input.codexLaunchEnv ? { launchEnv: input.codexLaunchEnv } : {})
  })
  commitAttachedPtySize({
    result: adoptedResult,
    requested: { cols: state.args.cols, rows: state.args.rows },
    cachedBeforeAttach: state.provisionalPtySize?.cachedBeforeAttach,
    screens: runtime?.parts.screens
  })
  if (!state.args.connectionId && state.codexSelectionTarget.runtime !== 'wsl') {
    runtime?.parts.usageLimits.reconcileHydratedTerminalLimit(
      makePaneKey(surface.tabId, surface.leafId)
    )
  }
  return {
    kind: 'adopted',
    result: { ...input.response, isReattach: true, agentSessionEnsure: adopted }
  }
}
