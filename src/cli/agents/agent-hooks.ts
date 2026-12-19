import { join } from 'node:path'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { rejectRemoteSelectionFlags } from '../dispatch/remote-selection-flag-rejection'
import { RuntimeClientError } from '../runtime/connection/types'
import type { RuntimeClient } from '../runtime/client'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { getDefaultUserDataPath } from '../runtime/profile/metadata'
import { ensureCliAppEnvironment } from '../runtime/profile/cli-app-environment'
import {
  AGENT_HOOK_CONSENT_ACTIVE,
  isAgentHookConsentProfile
} from '../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type { AgentHooksStatusResult } from '../../shared/agent-hook-listener/configuration/agent-hook-types'
import { DEFAULT_LOCAL_ORCA_PROFILE_ID } from '../../shared/orca-profiles/orca-profiles'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import type {
  AgentHookSettings,
  AgentHookSettingsUpdate,
  ProfileStateOfflineLocation
} from '../../main/persistence/profile-state/offline-access/profile-state-offline-settings'
import { formatAgentHookCommandResult, type AgentHookCommandResult } from './agent-hooks-format'

// Covers managed-home verification, WSL identity, trust grant, and bounded app-server reap.
const WSL_CODEX_PREPARE_TIMEOUT_MS = 50_000

async function getSettingsPath(): Promise<string> {
  const { resolveAgentHookSettingsPath } =
    await import('../../main/persistence/profile-state/offline-access/profile-state-offline-settings.js')
  return resolveAgentHookSettingsPath(
    (await getProfileStateLocation()) ?? legacyProfileStateLocation()
  )
}

async function getProfileStateLocation(): Promise<ProfileStateOfflineLocation | undefined> {
  const { getActiveProfileStateLocation } = await import('../profiles/profile-state-location.js')
  return getActiveProfileStateLocation()
}

function legacyProfileStateLocation(): ProfileStateOfflineLocation {
  const userDataPath = getDefaultUserDataPath()
  return {
    dataFile: join(userDataPath, 'orca-data.json'),
    databaseFile: join(userDataPath, 'profile-state.db'),
    profileId: DEFAULT_LOCAL_ORCA_PROFILE_ID
  }
}

async function readHookSettingsFromDisk(): Promise<AgentHookSettings> {
  const { acquireProfileStateRuntimeAdmission } =
    await import('../../main/persistence/profile-state/access/profile-state-access.js')
  const admission = acquireProfileStateRuntimeAdmission(getDefaultUserDataPath())
  try {
    return await readAdmittedHookSettingsFromDisk()
  } finally {
    admission.release()
  }
}

async function readAdmittedHookSettingsFromDisk(): Promise<AgentHookSettings> {
  const { readAgentHookSettingsFromProfileState } =
    await import('../../main/persistence/profile-state/offline-access/profile-state-offline-settings.js')
  return readAgentHookSettingsFromProfileState(
    (await getProfileStateLocation()) ?? legacyProfileStateLocation()
  )
}

async function updateEnabledOnDisk(enabled: boolean): Promise<AgentHookSettingsUpdate> {
  const { assertOfflineProfileStateMutationRuntime } =
    await import('../../main/persistence/profile-state/offline-access/profile-state-offline-settings.js')
  assertOfflineProfileStateMutationRuntime()
  const { acquireProfileStateMaintenance } =
    await import('../../main/persistence/profile-state/access/profile-state-access.js')
  // A stopped-status response cannot exclude startup racing the first import.
  const maintenance = acquireProfileStateMaintenance(getDefaultUserDataPath())
  try {
    return await updateAdmittedEnabledOnDisk(enabled)
  } finally {
    maintenance.release()
  }
}

async function updateAdmittedEnabledOnDisk(enabled: boolean): Promise<AgentHookSettingsUpdate> {
  const { updateAgentHookSettingsFromProfileState, readAgentHookSettingsFromProfileState } =
    await import('../../main/persistence/profile-state/offline-access/profile-state-offline-settings.js')
  let location = await getProfileStateLocation()
  if (!location) {
    const legacy = legacyProfileStateLocation()
    const { classifyProfileStateStorage } =
      await import('../../main/persistence/profile-state/database/profile-state-storage-classification.js')
    const storage = classifyProfileStateStorage(legacy.dataFile, legacy.databaseFile)
    if (storage !== 'json-only' && storage !== 'neither') {
      throw new RuntimeClientError('runtime_error', 'Profile state has no active profile index.')
    }
    // Validate retained recovery evidence and source bytes before creating the index.
    readAgentHookSettingsFromProfileState(legacy)
    const { ensureActiveOrcaProfile } =
      await import('../../main/orca-profiles/profile-index-store.js')
    const profile = ensureActiveOrcaProfile(getDefaultUserDataPath())
    location = {
      dataFile: profile.dataFile,
      databaseFile: profile.stateDatabaseFile,
      profileId: profile.profile.id
    }
  }
  return updateAgentHookSettingsFromProfileState(location, enabled)
}

async function updateRunningRuntime(client: RuntimeClient, enabled: boolean): Promise<boolean> {
  const status = await client.getOfflineRuntimeAdmission()
  if (!status.reachable) {
    if (status.legacyPidRunning) {
      throw new RuntimeClientError(
        'runtime_error',
        'Orca is running but unavailable. Retry when it responds, or stop Orca before changing agent hooks offline.'
      )
    }
    return false
  }
  await client.call('settings.update', { agentStatusHooksEnabled: enabled }, { timeoutMs: 10_000 })
  return true
}

/** Null when no runtime answers; a running app owns the live setting. */
async function readRunningRuntimeHooksEnabled(client: RuntimeClient): Promise<boolean | null> {
  if (!(await client.getOfflineRuntimeAdmission()).reachable) {
    return null
  }
  const response = await client.call<{
    settings: Pick<GlobalSettings, 'agentStatusHooksEnabled'>
  }>('settings.get')
  return response.result.settings.agentStatusHooksEnabled !== false
}

function localSuccess<TResult>(result: TResult): RuntimeRpcSuccess<TResult> {
  return {
    id: 'local',
    ok: true,
    result,
    _meta: {
      runtimeId: 'local'
    }
  }
}

async function readOnlineHooksOnStatuses(
  client: RuntimeClient,
  getLiveStatuses: () => Promise<AgentHooksStatusResult['statuses']>
): Promise<AgentHooksStatusResult['statuses']> {
  try {
    const response = await client.call<AgentHooksStatusResult>('agentHooks.status')
    if (response.result.statuses.some((status) => status.skipReason === 'not_consented')) {
      return response.result.statuses
    }
  } catch (error) {
    if (!(error instanceof RuntimeClientError && error.code === 'method_not_found')) {
      throw error
    }
  }
  return await getLiveStatuses()
}

async function setAgentHooksEnabled(
  client: RuntimeClient,
  enabled: boolean
): Promise<AgentHookCommandResult> {
  const { applyAgentStatusHooksEnabled, getManagedAgentHookStatuses } =
    await import('../../main/agent-hooks/installation/managed-agent-hook-controls.js')
  const updatedRuntime = await updateRunningRuntime(client, enabled)
  const offlineUpdate = updatedRuntime ? null : await updateEnabledOnDisk(enabled)
  const settingsPath = offlineUpdate?.settingsPath ?? (await getSettingsPath())
  const statuses = updatedRuntime
    ? enabled && AGENT_HOOK_CONSENT_ACTIVE
      ? await readOnlineHooksOnStatuses(client, getManagedAgentHookStatuses)
      : await getManagedAgentHookStatuses()
    : await applyAgentStatusHooksEnabled(enabled, offlineUpdate?.settings)
  return {
    enabled,
    settingsPath,
    appliedBy: updatedRuntime ? 'runtime' : 'offline',
    statuses
  }
}

export const AGENT_HOOK_HANDLERS: Record<string, CommandHandler> = {
  'agent hooks prepare-codex': async ({ client, flags }) => {
    rejectRemoteHookSelection(flags)
    if (!process.env.WSL_DISTRO_NAME?.trim()) {
      // Native wrappers through v1.4.216 still call this; retain the no-op until they are unsupported.
      return
    }
    try {
      await client.call(
        'agentHooks.prepareCodexForWslPane',
        {
          codexHome: process.env.CODEX_HOME ?? '',
          orcaCodexHome: process.env.ORCA_CODEX_HOME ?? '',
          wslDistro: process.env.WSL_DISTRO_NAME
        },
        { timeoutMs: WSL_CODEX_PREPARE_TIMEOUT_MS }
      )
    } catch {
      // Best effort: old or unavailable runtimes must not block Codex launch.
    }
  },
  'agent hooks status': async ({ client, json }) => {
    if (client.isRemote) {
      let response: RuntimeRpcSuccess<AgentHooksStatusResult>
      try {
        response = await client.call<AgentHooksStatusResult>('agentHooks.status')
      } catch (error) {
        if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
          throw new RuntimeClientError(
            'incompatible_runtime',
            'This Orca server does not report agent hook status yet. Update the server and try again.'
          )
        }
        throw error
      }
      const remoteResult: AgentHookCommandResult = {
        target: client.environmentSelector ?? 'remote',
        enabled: response.result.enabled,
        appliedBy: 'runtime',
        statuses: response.result.statuses,
        ...(response.result.managedHosts?.length
          ? { managedHosts: response.result.managedHosts }
          : {})
      }
      printResult({ ...response, result: remoteResult }, json, formatAgentHookCommandResult)
      return
    }
    ensureCliAppEnvironment()
    const settingsPath = await getSettingsPath()
    if ((await client.getOfflineRuntimeAdmission()).reachable) {
      try {
        const response = await client.call<AgentHooksStatusResult>('agentHooks.status')
        const result: AgentHookCommandResult = {
          enabled: response.result.enabled,
          settingsPath,
          appliedBy: 'runtime',
          statuses: response.result.statuses,
          ...(response.result.managedHosts?.length
            ? { managedHosts: response.result.managedHosts }
            : {})
        }
        printResult({ ...response, result }, json, formatAgentHookCommandResult)
        return
      } catch (error) {
        // Older local runtimes predate `agentHooks.status`; fall back to local-only reporting.
        if (!(error instanceof RuntimeClientError && error.code === 'method_not_found')) {
          throw error
        }
      }
    }
    const { getManagedAgentHookStatuses } =
      await import('../../main/agent-hooks/installation/managed-agent-hook-controls.js')
    const runtimeEnabled = await readRunningRuntimeHooksEnabled(client)
    const diskSettings = runtimeEnabled === null ? await readHookSettingsFromDisk() : null
    const liveStatuses = await getManagedAgentHookStatuses()
    const statuses =
      diskSettings && isAgentHookConsentProfile(diskSettings)
        ? (
            await import('../../main/agent-hooks/installation/managed-agent-hook-status-report.js')
          ).mergeManagedAgentHookReport(liveStatuses, diskSettings)
        : liveStatuses
    const result: AgentHookCommandResult = {
      enabled: runtimeEnabled ?? diskSettings?.agentStatusHooksEnabled ?? true,
      settingsPath,
      appliedBy: runtimeEnabled === null ? 'offline' : 'runtime',
      statuses
    }
    printResult(localSuccess(result), json, formatAgentHookCommandResult)
  },
  'agent hooks off': async ({ client, json, flags }) => {
    rejectRemoteHookSelection(flags)
    ensureCliAppEnvironment()
    const result = await setAgentHooksEnabled(client, false)
    printResult(localSuccess(result), json, formatAgentHookCommandResult)
  },
  'agent hooks on': async ({ client, json, flags }) => {
    rejectRemoteHookSelection(flags)
    ensureCliAppEnvironment()
    const result = await setAgentHooksEnabled(client, true)
    printResult(localSuccess(result), json, formatAgentHookCommandResult)
  }
}

function rejectRemoteHookSelection(flags: ReadonlyMap<string, string | boolean>): void {
  rejectRemoteSelectionFlags(
    flags,
    'agent hooks; run this command on the machine whose hooks you want to manage.'
  )
}
