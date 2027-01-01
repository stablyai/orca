import { session, type Session } from 'electron'
import type { BrowserSessionProfile } from '#shared/browser/workspaces/browser-workspace-types'
import { retireProxySessionApplication } from '../../../network/proxy-settings'
import { withCookieMutationLock } from '../../cookies/mutation/cookie-mutation-lock'
import {
  clearBrowserSessionPartitionPolicies,
  forgetBrowserSessionPartitionConfiguration,
  installBrowserSessionPartitionPoliciesSync,
  retireBrowserSessionUserAgentPolicy
} from '../partition-policies/browser-session-partition-policies'
import { invalidateBrowserSessionProxyApplication } from '../proxy/browser-session-proxy'
import { cancelBrowserWebAuthnAccountRequestsForSession } from '../../webauthn/browser-webauthn-account-picker'
import { detachBrowserExtensionsFromProfileSession } from '../../extensions/profile-sessions/browser-extension-session-loader'

const warnProxyReleaseFailed = (partition: string) => (): void => {
  console.warn('[proxy] Failed to release proxy from browser partition', partition)
}

export async function retireFailedBrowserSessionProfile(
  partition: string,
  sess: Session
): Promise<void> {
  const { admittedSessionCookieTracker, stopTrackingSessionCookies } =
    await import('../../cookies/session-restore/browser-session-cookie-tracker')
  const tracker = admittedSessionCookieTracker(sess)
  if (tracker) {
    stopTrackingSessionCookies(tracker.filePath)
  }
  const retirement = retireProxySessionApplication(sess)
  try {
    clearBrowserSessionPartitionPolicies(partition, sess)
  } catch {
    // Best-effort policy cleanup must not skip retirement.
  }
  try {
    await retirement
  } catch {
    warnProxyReleaseFailed(partition)()
  }
}

/** Synchronously fences a deleted profile's local Session (deny policies, credential clear, cookie & proxy retirement). */
export function fenceDeletedBrowserSessionProfileSync(profile: BrowserSessionProfile): boolean {
  try {
    const sess = session.fromPartition(profile.partition)
    invalidateBrowserSessionProxyApplication(sess)
    void retireProxySessionApplication(sess).catch(warnProxyReleaseFailed(profile.partition))
    // A previously configured session must replace its allow handlers too.
    forgetBrowserSessionPartitionConfiguration(profile.partition)
    installBrowserSessionPartitionPoliciesSync(profile, {
      downloads: 'deny',
      permissions: 'deny',
      userAgentExceptions: false
    })
    forgetBrowserSessionPartitionConfiguration(profile.partition)
    cancelBrowserWebAuthnAccountRequestsForSession(sess)
    return true
  } catch {
    return false
  }
}

/** Profile delete, after the registry has dropped it: fence local session immediately and clean local & route storage independently. */
export async function retireDeletedBrowserSessionProfile(
  profile: BrowserSessionProfile,
  beforeRetirement?: () => Promise<void> | undefined,
  pendingCookieRestore?: Promise<void> | null,
  alreadyFenced = false
): Promise<void> {
  const fenced = alreadyFenced || fenceDeletedBrowserSessionProfileSync(profile)
  const forgetImportRecord = import('../../cookies/refresh/browser-cookie-import-record')
    .then(({ forgetCookieImportRecord }) => forgetCookieImportRecord(profile.partition))
    .catch(() => {})
  const routeCleanup = (async () => {
    try {
      await beforeRetirement?.()
    } catch (error) {
      // Why: the profile is already deleted and persisted, so route cleanup stays best-effort.
      console.warn('[browser-session] Failed to retire route partitions for deleted profile', error)
    }
  })()
  const partitionDirectoryCleanup = (async () => {
    try {
      const [
        { currentBrowserRoutePartitionBindingFilePath, routePartitionDataRoot },
        { partitionDirectory },
        { browserRoutePartitionPendingDeletesPath, queueBrowserRoutePartitionDirectoryDelete }
      ] = await Promise.all([
        import('../../routing/partitions/browser-route-partition-binding-runtime'),
        import('../../routing/partitions/browser-route-partition-storage-lifecycle'),
        import('../../routing/partitions/browser-route-partition-pending-deletes')
      ])
      await queueBrowserRoutePartitionDirectoryDelete(
        browserRoutePartitionPendingDeletesPath(currentBrowserRoutePartitionBindingFilePath()),
        partitionDirectory({ partitionDataRoot: routePartitionDataRoot() }, profile.partition)
      )
    } catch (error) {
      console.warn('[browser-session] Failed to queue deleted profile partition directory', error)
    }
  })()
  await Promise.all([
    forgetImportRecord,
    routeCleanup,
    partitionDirectoryCleanup,
    clearDeletedBrowserSessionProfile(profile, pendingCookieRestore, fenced)
  ])
}

async function clearDeletedBrowserSessionProfile(
  profile: BrowserSessionProfile,
  pendingCookieRestore: Promise<void> | null | undefined,
  releaseStarted: boolean
): Promise<void> {
  try {
    await detachBrowserExtensionsFromProfileSession(profile)
  } catch (error) {
    // Why: the profile is already deleted, so a teardown throw must not skip the storage wipe.
    console.warn('[browser-session] Failed to unload extensions for deleted profile', error)
  }
  // Drain any in-flight startup cookie restore before wiping storage so it cannot repopulate cookies afterward.
  if (pendingCookieRestore) {
    await pendingCookieRestore.catch(() => {})
  }
  // Why: clear the partition's storage under the cookie mutation lock so in-flight imports finish before the final wipe.
  try {
    const sess = session.fromPartition(profile.partition)
    forgetBrowserSessionPartitionConfiguration(profile.partition)
    retireBrowserSessionUserAgentPolicy(sess)
    invalidateBrowserSessionProxyApplication(sess)
    if (!releaseStarted) {
      void retireProxySessionApplication(sess).catch(warnProxyReleaseFailed(profile.partition))
    }
    // Why: persistent partitions can retain service workers after every WebContents dies, so a retired session's deny policies must remain permanent.
    cancelBrowserWebAuthnAccountRequestsForSession(sess)
    await withCookieMutationLock(sess, async () => {
      await sess.clearStorageData()
      await sess.clearCache()
    })
  } catch {
    // Why: cleanup is best-effort — the profile is already out of the registry, so will-attach-webview blocks it regardless.
  }
}
