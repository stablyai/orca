import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { ComputerUsePermissionStatusResult } from '../../../../shared/computer/computer-use-permissions-types'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { Repo } from '../../../../shared/repository/repo-types'

export type SetupScriptProbeState = {
  signature: string | null
  ready: boolean
  hasSetupScript: boolean
}

export type SetupGuideProgressReadinessInput = {
  refreshEnabled: boolean
  settingsLoaded: boolean
  preflightStatusChecked: boolean
  linearStatusChecked: boolean
  jiraStatusChecked: boolean
  browserUseSkillDiscoveryLoading: boolean
  computerUseSkillDiscoveryLoading: boolean
  orchestrationSkillDiscoveryLoading: boolean
  setupScriptProbeReady: boolean
  computerUseSkillInstalled: boolean
  computerUsePermissionStatusChecked: boolean
}

export const INITIAL_SETUP_SCRIPT_PROBE_STATE: SetupScriptProbeState = {
  signature: null,
  ready: false,
  hasSetupScript: false
}

export function getSetupScriptProbeSignature(
  settings: Pick<GlobalSettings, 'activeRuntimeEnvironmentId'> | null | undefined,
  orderedGitRepos: readonly Pick<Repo, 'id' | 'hookSettings' | 'connectionId' | 'executionHostId'>[]
): string | null {
  if (!settings) {
    return null
  }
  // Canonicalize repo order so switching activeRepoId does not invalidate the shared probe cache.
  const descriptors = orderedGitRepos
    .map((repo) => ({
      id: repo.id,
      host: getRepoExecutionHostId(repo),
      commandSourcePolicy: repo.hookSettings?.commandSourcePolicy ?? null,
      setup: repo.hookSettings?.scripts?.setup ?? null
    }))
    .sort((a, b) => (a.host !== b.host ? a.host.localeCompare(b.host) : a.id.localeCompare(b.id)))
  // Hook probes belong to each repo’s host, so host changes invalidate readiness.
  return JSON.stringify({ repos: descriptors })
}

export function markSetupScriptProbePending(
  current: SetupScriptProbeState,
  signature: string | null
): SetupScriptProbeState {
  if (current.signature === signature) {
    return current
  }
  return { signature, ready: false, hasSetupScript: false }
}

export function settleSetupScriptProbe(
  current: SetupScriptProbeState,
  signature: string,
  hasSetupScript: boolean
): SetupScriptProbeState {
  if (current.signature !== signature) {
    return current
  }
  return { signature, ready: true, hasSetupScript }
}

export function getCurrentSetupScriptProbeState(
  current: SetupScriptProbeState,
  signature: string | null
): SetupScriptProbeState {
  if (current.signature === signature) {
    return current
  }
  return { signature, ready: false, hasSetupScript: false }
}

export function getSetupGuideProgressReady(input: SetupGuideProgressReadinessInput): boolean {
  return (
    input.refreshEnabled &&
    input.settingsLoaded &&
    input.preflightStatusChecked &&
    input.linearStatusChecked &&
    input.jiraStatusChecked &&
    !input.browserUseSkillDiscoveryLoading &&
    !input.computerUseSkillDiscoveryLoading &&
    !input.orchestrationSkillDiscoveryLoading &&
    input.setupScriptProbeReady &&
    (!input.computerUseSkillInstalled || input.computerUsePermissionStatusChecked)
  )
}

export function getComputerUsePermissionSetupState(
  status: ComputerUsePermissionStatusResult | null
): { ready: boolean; unavailable: boolean } {
  return {
    ready:
      status !== null &&
      status.helperUnavailableReason === null &&
      status.permissions.every((permission) => permission.status !== 'not-granted'),
    unavailable: status !== null && status.helperUnavailableReason !== null
  }
}
