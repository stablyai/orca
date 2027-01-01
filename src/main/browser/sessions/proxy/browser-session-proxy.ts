import { session, type Session } from 'electron'
import type { BrowserSessionProfile } from '#shared/browser/workspaces/browser-workspace-types'
import type { ManagedBrowserProfileOwner } from '#shared/browser/profiles/browser-profile-scope'
import {
  applyProxySettingsToSession,
  awaitProxySessionApplication,
  clearProxySessionCredentials,
  isProxySessionRetired
} from '../../../network/proxy-settings'
import type { NetworkProxySettings } from '#shared/network/network-proxy'
import {
  readNetworkProxySettings,
  readProjectProxySettings,
  setNetworkProxySettingsSource
} from '../../network/execution-routes/browser-network-proxy-settings-source'

let proxyPolicyGeneration = 0
// Stop stale readiness loops before a removed partition's queued proxy release.
const browserSessionProxyApplicationGenerations = new WeakMap<Session, number>()

export function setBrowserNetworkProxySettingsResolver(
  resolver: (() => NetworkProxySettings) | null
): void {
  setNetworkProxySettingsSource(resolver)
  if (!resolver) {
    proxyPolicyGeneration = 0
  }
}

export async function applyProxyToBrowserSession(
  sess: Session,
  owner?: ManagedBrowserProfileOwner
): Promise<void> {
  const applicationGeneration = browserSessionProxyApplicationGenerations.get(sess) ?? 0
  let observedGeneration: number
  do {
    observedGeneration = proxyPolicyGeneration
    // A project-owned profile uses its project proxy; unowned profiles keep the global proxy.
    const resolved = (await readProjectProxySettings(owner)) ?? readNetworkProxySettings()
    if (!resolved) {
      return
    }
    await applyProxySettingsToSession(sess, resolved)
  } while (
    applicationGeneration === (browserSessionProxyApplicationGenerations.get(sess) ?? 0) &&
    observedGeneration !== proxyPolicyGeneration
  )
}

/** Two-attempt initial proxy apply matching startup's recovery before first page load. */
export async function applyInitialProxyToSession(
  sess: Session,
  isCurrent: () => boolean,
  owner?: ManagedBrowserProfileOwner
): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (!isCurrent() || isProxySessionRetired(sess)) {
      return false
    }
    try {
      await applyProxyToBrowserSession(sess, owner)
      return !isProxySessionRetired(sess)
    } catch {
      clearProxySessionCredentials(sess)
      if (!isCurrent() || isProxySessionRetired(sess)) {
        return false
      }
    }
  }
  console.warn('[proxy] Failed to apply network proxy settings to browser sessions')
  return false
}

export function invalidateBrowserSessionProxyApplication(sess: Session): void {
  const generation = browserSessionProxyApplicationGenerations.get(sess) ?? 0
  browserSessionProxyApplicationGenerations.set(sess, generation + 1)
}

export async function applyBrowserSessionProxies(
  profiles: BrowserSessionProfile[],
  settings?: NetworkProxySettings
): Promise<void> {
  const fallback = settings ?? readNetworkProxySettings()
  proxyPolicyGeneration += 1
  await settleBrowserSessionProxyApplications(profiles, async (profile, sess) => {
    const resolved = (await readProjectProxySettings(profile.owner)) ?? fallback
    if (!resolved) {
      return
    }
    await applyProxySettingsToSession(sess, resolved)
  })
}

export async function awaitBrowserSessionProxies(profiles: BrowserSessionProfile[]): Promise<void> {
  await settleBrowserSessionProxyApplications(profiles, async (profile, sess) => {
    if (!(await awaitProxySessionApplication(sess))) {
      await applyProxyToBrowserSession(sess, profile.owner)
    }
  })
}

async function settleBrowserSessionProxyApplications(
  profiles: BrowserSessionProfile[],
  apply: (profile: BrowserSessionProfile, sess: Session) => Promise<unknown>
): Promise<void> {
  const failedPartitions = (
    await Promise.all(
      profiles.map(async (profile) => {
        try {
          await apply(profile, session.fromPartition(profile.partition))
          return null
        } catch {
          console.warn('[proxy] Failed to apply proxy to browser partition', profile.partition)
          return profile.partition
        }
      })
    )
  ).filter((partition): partition is string => partition !== null)
  if (failedPartitions.length > 0) {
    throw new Error(`Failed to apply proxy to browser partitions: ${failedPartitions.join(', ')}`)
  }
}
