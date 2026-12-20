import { createHash } from 'node:crypto'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import {
  BUN_AOT_POLICY_MAX_BYTES,
  parseBunAotRolloutPolicy,
  type BunAotRolloutPolicy
} from '../../shared/runtime/bun-aot-rollout-policy'
import { getMainHttpClient } from '../network/http-client'
import {
  readCachedReleaseAssetPolicyAsync,
  releaseAssetPolicyCacheFileName,
  ReleaseAssetPolicyLiveUpdater,
  type ReleaseAssetPolicyChannel,
  type ReleaseAssetPolicySpec
} from '../remote-policies/release-asset-policy-live-update'

const BUN_AOT_ROLLOUT_POLICY_SPEC: ReleaseAssetPolicySpec<BunAotRolloutPolicy> = {
  name: 'bun-aot-policy',
  releaseTag: (channel) => `bun-aot-policy-${channel}`,
  assetName: 'bun-aot-policy.json',
  maxBytes: BUN_AOT_POLICY_MAX_BYTES,
  parse: parseBunAotRolloutPolicy
}

type PolicyListener = (policy: BunAotRolloutPolicy) => void

let activePolicy: BunAotRolloutPolicy | null = null
const listeners = new Set<PolicyListener>()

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

function selectEffectivePolicy(
  current: BunAotRolloutPolicy | null,
  incoming: BunAotRolloutPolicy | null
): BunAotRolloutPolicy | null {
  if (!current) {
    return incoming
  }
  if (!incoming) {
    return current
  }
  if (incoming.revision > current.revision) {
    return incoming
  }
  if (incoming.revision === current.revision && incoming.killSwitch === true) {
    return incoming
  }
  return current
}

export async function readCachedBunAotRolloutPolicy(
  userDataPath: string,
  appVersion: string
): Promise<BunAotRolloutPolicy | null> {
  const cached = await readCachedReleaseAssetPolicyAsync(
    BUN_AOT_ROLLOUT_POLICY_SPEC,
    userDataPath,
    appVersion
  )
  activePolicy = selectEffectivePolicy(activePolicy, cached)
  return activePolicy
}

export function getActiveBunAotRolloutPolicy(): BunAotRolloutPolicy | null {
  return activePolicy
}

export function onBunAotRolloutPolicyUpdated(listener: PolicyListener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function publishPolicy(policy: BunAotRolloutPolicy): void {
  activePolicy = policy
  for (const listener of listeners) {
    listener(policy)
  }
}

export function startBunAotPolicyLiveUpdates(): void {
  const environment = getAppEnvironment()
  const updater = new ReleaseAssetPolicyLiveUpdater(BUN_AOT_ROLLOUT_POLICY_SPEC, {
    userDataPath: environment.getPath('userData'),
    appVersion: environment.getVersion(),
    isPackaged: environment.isPackaged(),
    fetch: (url, init) => getMainHttpClient().fetch(url, init),
    onFetched: (policy, downloaded) => {
      // Honor a freshly downloaded kill-switch only when >= current policy, and never let a stale
      // refresh revert an already-active kill switch at the same or higher revision.
      const candidate = selectEffectivePolicy(policy, downloaded) ?? policy
      publishPolicy(selectEffectivePolicy(activePolicy, candidate) ?? candidate)
    }
  })
  void updater.start()
  environment.onWillQuit(() => updater.stop())
}
