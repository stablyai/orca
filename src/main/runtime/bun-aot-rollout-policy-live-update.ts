import { createHash } from 'node:crypto'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { MAIN_RELEASE_REPO } from '../../shared/updater/release-channel'
import {
  BUN_AOT_POLICY_MAX_BYTES,
  parseBunAotRolloutPolicy,
  type BunAotRolloutPolicy
} from '../../shared/runtime/bun-aot-rollout-policy'
import { getMainHttpClient } from '../network/http-client'
import {
  readCachedReleaseAssetPolicyAsync,
  releaseAssetPolicyCacheFileName,
  releaseAssetPolicyChannelForAppVersion,
  ReleaseAssetPolicyLiveUpdater,
  type ReleaseAssetPolicyChannel,
  type ReleaseAssetPolicySpec
} from '../remote-policies/release-asset-policy-live-update'

// Every released app reads these raw repo paths, so keep the files in place. Apps up to 1.4.319 read
// config/bun-aot-policy/{next,stable}.json; their macOS runtime has no SQLite of its own (#78037).
const BUN_AOT_ROLLOUT_POLICY_SPEC: ReleaseAssetPolicySpec<BunAotRolloutPolicy> = {
  name: 'bun-aot-policy-v2',
  assetUrl: (channel) =>
    `https://raw.githubusercontent.com/${MAIN_RELEASE_REPO}/main/config/bun-aot-policy/v2/${channel}.json`,
  maxBytes: BUN_AOT_POLICY_MAX_BYTES,
  parse: parseBunAotRolloutPolicy
}

type PolicyListener = (policy: BunAotRolloutPolicy) => void

const activePolicyByScope = new Map<string, BunAotRolloutPolicy>()
let primaryScopeKey: string | null = null
const listeners = new Set<PolicyListener>()

function policyScopeKey(userDataPath: string, appVersion: string): string | null {
  const channel = releaseAssetPolicyChannelForAppVersion(appVersion)
  return channel ? `${userDataPath}\0${channel}` : null
}

function selectNewerPolicy(
  current: BunAotRolloutPolicy | undefined,
  incoming: BunAotRolloutPolicy | null
): BunAotRolloutPolicy | null {
  if (!current) {
    return incoming
  }
  if (!incoming) {
    return current
  }
  return incoming.revision > current.revision ? incoming : current
}

export function bunAotRolloutPolicyCacheFileName(channel: ReleaseAssetPolicyChannel): string {
  return releaseAssetPolicyCacheFileName(BUN_AOT_ROLLOUT_POLICY_SPEC, channel)
}

/** Stable 0-99 bucket per install so widening a rollout keeps already-enrolled machines enrolled. */
export function bunAotRolloutBucket(installId: string | undefined): number | null {
  if (!installId) {
    return null
  }
  return (
    createHash('sha256').update(`bun-aot-runtime-rollout:${installId}`).digest().readUInt32BE(0) %
    100
  )
}

export async function readCachedBunAotRolloutPolicy(
  userDataPath: string,
  appVersion: string
): Promise<BunAotRolloutPolicy | null> {
  const scopeKey = policyScopeKey(userDataPath, appVersion)
  const cached = await readCachedReleaseAssetPolicyAsync(
    BUN_AOT_ROLLOUT_POLICY_SPEC,
    userDataPath,
    appVersion
  )
  if (!scopeKey) {
    return cached
  }
  primaryScopeKey ??= scopeKey
  const effective = selectNewerPolicy(activePolicyByScope.get(scopeKey), cached)
  if (effective) {
    activePolicyByScope.set(scopeKey, effective)
  }
  return effective
}

export function getActiveBunAotRolloutPolicy(
  userDataPath?: string,
  appVersion?: string
): BunAotRolloutPolicy | null {
  const key =
    userDataPath !== undefined && appVersion !== undefined
      ? policyScopeKey(userDataPath, appVersion)
      : primaryScopeKey
  return key ? (activePolicyByScope.get(key) ?? null) : null
}

export function onBunAotRolloutPolicyUpdated(listener: PolicyListener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function publishPolicy(scopeKey: string | null, policy: BunAotRolloutPolicy): void {
  if (scopeKey) {
    primaryScopeKey = scopeKey
    const effective = selectNewerPolicy(activePolicyByScope.get(scopeKey), policy) ?? policy
    activePolicyByScope.set(scopeKey, effective)
    for (const listener of listeners) {
      listener(effective)
    }
    return
  }
  for (const listener of listeners) {
    listener(policy)
  }
}

export function startBunAotPolicyLiveUpdates(): void {
  const environment = getAppEnvironment()
  const userDataPath = environment.getPath('userData')
  const appVersion = environment.getVersion()
  const scopeKey = policyScopeKey(userDataPath, appVersion)
  if (scopeKey) {
    primaryScopeKey = scopeKey
  }
  let hydratedOfflineCache = false
  const updater = new ReleaseAssetPolicyLiveUpdater(BUN_AOT_ROLLOUT_POLICY_SPEC, {
    userDataPath,
    appVersion,
    isPackaged: environment.isPackaged(),
    fetch: (url, init) => getMainHttpClient().fetch(url, init),
    onFetched: (policy) => {
      publishPolicy(scopeKey, policy)
    },
    onFailed: () => {
      if (hydratedOfflineCache || !scopeKey || activePolicyByScope.has(scopeKey)) {
        return
      }
      hydratedOfflineCache = true
      void readCachedBunAotRolloutPolicy(userDataPath, appVersion)
        .then((cached) => {
          if (cached) {
            publishPolicy(scopeKey, cached)
          }
        })
        .catch(() => {})
    }
  })
  void updater.start()
  environment.onWillQuit(() => updater.stop())
}
