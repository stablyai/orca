import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RefreshAgentsResult } from '../../../../../preload/api/preflight/preflight-api'
import type { PreloadApi } from '../../../../../preload/api-types'
import { withSkillSourceOwners } from '#shared/skills/discovery/skill-source-owner'
import { SKILL_DELETE_CAPABILITY } from '../../../../../shared/skills/capabilities/skill-install-capability'
import { callRuntimeResult, getRemoteRuntimeStatus } from '../../runtime/client/web-runtime-calls'
import { requireActiveEnvironmentOrNull } from '../../runtime/client/web-runtime-session'
import { getBrowserPlatform } from '../web-storage'

export function createPreflightApi(): NonNullable<Partial<PreloadApi>['preflight']> {
  // Only for an unpaired browser: a failed call rejects, so the store keeps the last list and can retry.
  const fallbackRefreshAgents: RefreshAgentsResult = {
    agents: [],
    addedPathSegments: [],
    shellHydrationOk: false,
    pathSource: 'sync_seed_only',
    pathFailureReason: 'spawn_error'
  }
  return {
    check: (args) => callRuntimeResult('preflight.check', args),
    // The zcode probe spawns a host CLI; web must not decide the host’s install state.
    zcodeInteractiveCapability: async () => 'unknown' as const,
    detectAgents: async () => {
      if (!requireActiveEnvironmentOrNull()) {
        return []
      }
      return callRuntimeResult<
        Extract<RpcResultByMethod['preflight.detectAgents'], readonly unknown[]>
      >('preflight.detectAgents')
    },
    refreshAgents: (args) =>
      requireActiveEnvironmentOrNull()
        ? callRuntimeResult('preflight.refreshAgents', args)
        : Promise.resolve(fallbackRefreshAgents),
    detectRemoteAgents: async (args) =>
      requireActiveEnvironmentOrNull()
        ? callRuntimeResult('preflight.detectRemoteAgents', args)
        : []
  }
}

export function createDeveloperPermissionsApi(): NonNullable<
  Partial<PreloadApi>['developerPermissions']
> {
  return {
    getStatus: () => Promise.resolve([]),
    request: ({ id }) =>
      Promise.resolve({ id, status: 'unsupported', openedSystemSettings: false } as const),
    openSettings: () => Promise.resolve(),
    testLocalNetworkConnection: ({ host, port }) =>
      Promise.resolve({
        ok: false,
        host,
        port,
        testedAt: Date.now(),
        failure: 'unsupported'
      } as const)
  }
}

export function createComputerUsePermissionsApi(): NonNullable<
  Partial<PreloadApi>['computerUsePermissions']
> {
  return {
    getStatus: () => callRuntimeResult('computer.permissionsStatus', {}, 15_000),
    openSetup: (args) => callRuntimeResult('computer.permissions', args ?? {}, 15_000),
    reset: () =>
      Promise.resolve({
        platform: getBrowserPlatform(),
        helperAppPath: null,
        helperUnavailableReason: 'web_client',
        bundleId: null,
        permissions: []
      }),
    // Approvals are answered and kept on the desktop that shows the overlay.
    listBatchApprovedApps: () => Promise.resolve([]),
    removeBatchApprovedApp: () => Promise.resolve([])
  }
}

export function createSkillsApi(): NonNullable<Partial<PreloadApi>['skills']> {
  return {
    discover: async (target) =>
      withSkillSourceOwners(
        await callRuntimeResult<
          Extract<RpcResultByMethod['skills.discover'], { sources: unknown }>
        >('skills.discover', target, 15_000)
      ),
    // Why: browser clients have no local skill homes; remote hosts plan their own (not here).
    bundledPlan: () => Promise.reject(new Error('Updating Orca skills requires the desktop app.')),
    bundledExecute: () =>
      Promise.reject(new Error('Updating Orca skills requires the desktop app.')),
    bundledAutoUpdate: () =>
      Promise.reject(new Error('Updating Orca skills requires the desktop app.')),
    prepareShare: () => Promise.reject(new Error('Skill publishing requires the desktop app.')),
    publishShare: () => Promise.reject(new Error('Skill publishing requires the desktop app.')),
    cancelShare: () => Promise.resolve(),
    releaseShare: () => Promise.resolve(),
    resolveShare: () => Promise.reject(new Error('Skill share links require the desktop app.')),
    installShare: () => Promise.reject(new Error('Skill installation requires the desktop app.')),
    installBundleShare: () =>
      Promise.reject(new Error('Skill installation requires the desktop app.')),
    installPackageVersion: () =>
      Promise.reject(new Error('Skill installation requires the desktop app.')),
    installBundlePackageVersion: () =>
      Promise.reject(new Error('Skill installation requires the desktop app.')),
    cancelInstall: () => Promise.resolve({ cancelled: false }),
    previewInstall: () => Promise.reject(new Error('Skill installation requires the desktop app.')),
    previewBundleInstall: () =>
      Promise.reject(new Error('Skill installation requires the desktop app.')),
    removeInstall: () => Promise.reject(new Error('Skill installation requires the desktop app.')),
    // Disable deletion when the paired host predates the capability.
    deleteSupported: async () => {
      const status = await getRemoteRuntimeStatus().catch(() => null)
      return status?.capabilities?.includes(SKILL_DELETE_CAPABILITY) === true
    },
    previewDelete: (request) => callRuntimeResult('skills.previewDelete', request, 60_000),
    delete: (request) => callRuntimeResult('skills.delete', request, 5 * 60_000),
    listManagedInstalls: () =>
      Promise.reject(new Error('Skill installation requires the desktop app.')),
    getPackage: () => Promise.reject(new Error('Skill installation requires the desktop app.')),
    listOwnedShares: () =>
      Promise.reject(new Error('Skill package management requires the desktop app.')),
    revokeShare: () =>
      Promise.reject(new Error('Skill package management requires the desktop app.')),
    deletePackage: () =>
      Promise.reject(new Error('Skill package management requires the desktop app.')),
    listWslDistros: () => Promise.resolve([]),
    onInstallProgress: () => () => {},
    onShareProgress: () => () => {}
  }
}
