/** Desktop state a WSL host is given: agent accounts, chat naming, moved projects' settings, and the permission choice at Add. */
import type { WslHostAddResult } from '../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { projectWslHostChatNamingPush } from '../../../shared/settings/host-chat-naming-settings'
import type { Store } from '../../persistence/loading-store/store'
import {
  cancelWslOrcadHostAccountPush,
  pushWslOrcadHostAccountEnv
} from '../../wsl/orcad/wsl-orcad-host-account-push'
import { pushWslOrcadHostChatAutoName } from '../../wsl/orcad/wsl-orcad-host-chat-naming-push'
import { seedWslHostAgentPermission } from '../../wsl/host-lifecycle/wsl-host-permission-seed'
import {
  copyMovedProjectConfigToWslHost,
  wslMoveCommittedHosts
} from '../../persistence/moving-wsl-projects/desktop-state/wsl-move-project-config'
import { getWslHostService } from '../../wsl/host-lifecycle/wsl-host-service-instance'
import { wslOrcadHostSupports } from '../../wsl/orcad/wsl-orcad-host-environments'
import { onRuntimeEnvironmentRemoved } from '../../runtime/environments/catalog/runtime-environment-removal-hooks'
import { callRuntimeEnvironment } from '../../runtime/environments/requests/runtime-environment-transport-routing'

// Add waits for the seed, so a slow host must not hold the dialog for the default RPC timeout.
export const SEED_DEADLINE_MS = 5_000

/** Best-effort: a failed seed leaves the host at its own default, which Settings can still change. */
export async function seedHostPermission(
  userDataPath: string,
  local: Pick<GlobalSettings, 'agentPermissionDefault' | 'agentPermissionOverrides'>,
  environmentId: string
): Promise<void> {
  const call = (method: string, params: unknown) =>
    callRuntimeEnvironment(userDataPath, environmentId, method, params, SEED_DEADLINE_MS)
  await seedWslHostAgentPermission({
    local,
    call,
    hostSupports: (capability) =>
      wslOrcadHostSupports(environmentId, capability, () => call('status.get', undefined))
  }).catch((error) => {
    console.warn(`[wsl-hosts] Could not copy agent permissions to ${environmentId}:`, error)
  })
}

/**
 * Add, then the permission seed: awaited so a worker started right after Add launches with the copied
 * choice, but bounded by one deadline and never able to fail an Add that succeeded.
 */
export async function addWslHostThenSeedPermission(
  add: () => Promise<WslHostAddResult>,
  seed: (environmentId: string) => Promise<void>,
  deadlineMs = SEED_DEADLINE_MS
): Promise<WslHostAddResult> {
  const result = await add()
  if (!result.ok) {
    return result
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      console.warn(
        `[wsl-hosts] Gave up waiting to copy agent permissions to ${result.environmentId}.`
      )
      resolve()
    }, deadlineMs)
  })
  // A seed that throws before returning a promise must not fail the Add either.
  const seeded = Promise.resolve()
    .then(() => seed(result.environmentId))
    .catch(() => {})
  await Promise.race([seeded, deadline])
  clearTimeout(timer)
  return result
}

export function pushHostAccounts(
  getUserDataPath: () => string,
  environmentId: string,
  distro: string
): void {
  const call = (method: string, params: unknown) =>
    callRuntimeEnvironment(getUserDataPath(), environmentId, method, params)
  void pushWslOrcadHostAccountEnv({
    environmentId,
    distro,
    call,
    hostSupports: (capability) =>
      wslOrcadHostSupports(environmentId, capability, () => call('status.get', undefined))
  })
}

export const forgetPushesOfRemovedHosts = (): (() => void) =>
  onRuntimeEnvironmentRemoved(cancelWslOrcadHostAccountPush)

// A hung call must not hold that host's push queue.
const CHAT_AUTO_NAME_PUSH_TIMEOUT_MS = 15_000

export function pushHostChatAutoName(
  getUserDataPath: () => string,
  environmentId: string,
  store: Pick<Store, 'getSettings'>
): void {
  const call = (method: string, params: unknown) =>
    callRuntimeEnvironment(
      getUserDataPath(),
      environmentId,
      method,
      params,
      CHAT_AUTO_NAME_PUSH_TIMEOUT_MS
    )
  void pushWslOrcadHostChatAutoName(
    {
      environmentId,
      call,
      hostSupports: (capability) =>
        wslOrcadHostSupports(environmentId, capability, () => call('status.get', undefined))
    },
    () => {
      const settings = store.getSettings()
      return {
        nativeChatAutoName: settings.nativeChatAutoName !== false,
        antigravityChatNaming: settings.antigravityChatNaming === true,
        chatNaming: projectWslHostChatNamingPush(settings)
      }
    }
  )
}

/** Best-effort: the next connect tries again. */
export async function pushMovedProjectConfig(
  userDataPath: string,
  environmentId: string,
  store: Pick<Store, 'getProjects'>
): Promise<void> {
  const call = (method: string, params: unknown) =>
    callRuntimeEnvironment(userDataPath, environmentId, method, params, 15_000)
  await copyMovedProjectConfigToWslHost(userDataPath, environmentId, () => store.getProjects(), {
    call,
    hostSupports: (capability) =>
      wslOrcadHostSupports(environmentId, capability, () => call('status.get', undefined))
  }).catch((error) => {
    console.warn(`[wsl-move] Could not copy project settings to ${environmentId}:`, error)
  })
}

/** Never throws: a move finishes with or without its project settings. */
export async function pushMovedProjectConfigToConnectedHosts(
  userDataPath: string,
  store: Pick<Store, 'getProjects'>
): Promise<void> {
  try {
    for (const environmentId of wslMoveCommittedHosts(userDataPath)) {
      if (await getWslHostService()?.isConnected(environmentId)) {
        await pushMovedProjectConfig(userDataPath, environmentId, store)
      }
    }
  } catch (error) {
    console.warn('[wsl-move] Could not copy project settings after a move:', error)
  }
}
