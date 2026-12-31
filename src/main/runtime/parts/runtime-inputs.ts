import type { StatsCollector } from '../../stats/collector'
import { DESKTOP_TERMINAL_SCROLLBACK_ROWS_DEFAULT } from '#shared/terminal/replay/terminal-scrollback-policy'
import type {
  RuntimeConstructionBindings,
  RuntimeConstructionDependencies
} from '../construction/runtime-construction-dependencies'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import { collectLocalSavedStructuredAgentSessionIds } from '../agent-session/lifecycle/saved-structured-agent-session-restoration'

/** Works without the host's answer. */
type Defaulted =
  | 'canRecoverPersistentLocalPtys'
  | 'getAcceptedAgentReply'
  | 'getDesktopWindowStatus'
  | 'getPairedDeviceAccount'
  | 'getPairedDeviceName'
  | 'getSetupTerminalTitle'
  | 'headlessTerminalScrollbackRows'
  | 'legacyStructuredSessionTabIds'
  | 'persistBotEdits'
  | 'readObservedAgentStatusPaneIdentity'
  | 'skillTransactionRecovery'
  | 'subscribeAgentStatusRowChanges'

/** What the runtime is built from. A null binding is a feature this host does not have. */
export type RuntimeInputs = Readonly<
  { store: RuntimeStore | null; stats: StatsCollector | null } & Pick<
    RuntimeConstructionBindings,
    Defaulted
  > & {
      [Name in Exclude<keyof RuntimeConstructionBindings, Defaulted>]:
        | RuntimeConstructionBindings[Name]
        | null
    }
>

export function runtimeInputs(
  store: RuntimeStore | null = null,
  stats: StatsCollector | null = null,
  given: RuntimeConstructionDependencies = {}
): RuntimeInputs {
  return {
    store,
    stats,
    agentSessionClaimSigner: given.agentSessionClaimSigner ?? null,
    applySessionSearchSettings: given.applySessionSearchSettings ?? null,
    attestAgentHookCompatibilityAuthority: given.attestAgentHookCompatibilityAuthority ?? null,
    buildAgentHookPtyEnv: given.buildAgentHookPtyEnv ?? null,
    canRecoverPersistentLocalPtys: given.canRecoverPersistentLocalPtys ?? (() => true),
    checkHookAgentPresence: given.checkHookAgentPresence ?? null,
    dropAgentStatusForRemovedWorktree: given.dropAgentStatusForRemovedWorktree ?? null,
    forgetHookAgentExit: given.forgetHookAgentExit ?? null,
    getAcceptedAgentReply: given.getAcceptedAgentReply ?? (() => undefined),
    getAdditionalAiVaultCodexHomePaths: given.getAdditionalAiVaultCodexHomePaths ?? null,
    getAgentProviderSessionRowsForPane: given.getAgentProviderSessionRowsForPane ?? null,
    getAgentProviderSessionRowsForSession: given.getAgentProviderSessionRowsForSession ?? null,
    getAgentProviderSessionSnapshot:
      given.getAgentProviderSessionSnapshot ?? given.getAgentStatusSnapshot ?? null,
    getAgentStatusSnapshot: given.getAgentStatusSnapshot ?? null,
    getAgentStatusSnapshotForPane: given.getAgentStatusSnapshotForPane ?? null,
    getDesktopWindowStatus: given.getDesktopWindowStatus ?? (() => 'openable'),
    getLocalProvider: given.getLocalProvider ?? null,
    getPairedDeviceAccount: given.getPairedDeviceAccount ?? (() => null),
    getPairedDeviceName: given.getPairedDeviceName ?? (() => null),
    getPaneAgentIdentity: given.getPaneAgentIdentity ?? null,
    getPublicAgentStatusSnapshotForPane: given.getPublicAgentStatusSnapshotForPane ?? null,
    getSetupTerminalTitle: given.getSetupTerminalTitle ?? (() => 'Setup'),
    headlessTerminalScrollbackRows:
      given.headlessTerminalScrollbackRows ?? DESKTOP_TERMINAL_SCROLLBACK_ROWS_DEFAULT,
    legacyStructuredSessionTabIds:
      given.legacyStructuredSessionTabIds ?? collectLocalSavedStructuredAgentSessionIds(store),
    onClaudeTerminalEvidence: given.onClaudeTerminalEvidence ?? null,
    onPtyStopped: given.onPtyStopped ?? null,
    onTerminalAgentStatus: given.onTerminalAgentStatus ?? null,
    onTerminalProgramStatusFacet: given.onTerminalProgramStatusFacet ?? null,
    onTerminalSideEffects: given.onTerminalSideEffects ?? null,
    orchestrationEnvironmentTransport: given.orchestrationEnvironmentTransport ?? null,
    persistBotEdits: given.persistBotEdits ?? false,
    prepareAiVaultSessionResume: given.prepareAiVaultSessionResume ?? null,
    prepareClaudeAuth: given.prepareClaudeAuth ?? null,
    prepareCodexCatalogProbeHome: given.prepareCodexCatalogProbeHome ?? null,
    prepareCodexStructuredLaunch: given.prepareCodexStructuredLaunch ?? null,
    readHookCliWriterObservation: given.readHookCliWriterObservation ?? null,
    readObservedAgentStatusPaneIdentity:
      given.readObservedAgentStatusPaneIdentity ?? (() => ({ kind: 'unobserved' })),
    reconcileAgentStatusForEndedProcess: given.reconcileAgentStatusForEndedProcess ?? null,
    resolveCodexStructuredLaunchHome: given.resolveCodexStructuredLaunchHome ?? null,
    retireAgentHookCompatibilityAuthority: given.retireAgentHookCompatibilityAuthority ?? null,
    retireUserClosedPaneResume: given.retireUserClosedPaneResume ?? null,
    servedOrcaProfileId: given.servedOrcaProfileId ?? null,
    skillTransactionRecovery: given.skillTransactionRecovery ?? Promise.resolve(),
    structuredAgentStatusSink: given.structuredAgentStatusSink ?? null,
    subscribeAgentProviderSessionChanges: given.subscribeAgentProviderSessionChanges ?? null,
    subscribeAgentStatusRowChanges: given.subscribeAgentStatusRowChanges ?? (() => () => {}),
    workspaceSleepPlatform: given.workspaceSleepPlatform ?? null
  }
}
