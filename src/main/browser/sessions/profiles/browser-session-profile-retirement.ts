import { session, type Session } from 'electron'
import type { BrowserSessionProfile } from '../../../../shared/browser/workspaces/browser-workspace-types'
import { retireProxySessionApplication } from '../../../network/proxy-settings'
import {
  markCookieSessionRetired,
  withCookieMutationLock
} from '../../cookies/mutation/cookie-mutation-lock'
import {
  clearBrowserSessionPartitionPolicies,
  forgetBrowserSessionPartitionConfiguration,
  installBrowserSessionPartitionPoliciesSync,
  isBrowserSessionPartitionConfigured,
  retireBrowserSessionUserAgentPolicy
} from '../partition-policies/browser-session-partition-policies'
import { invalidateBrowserSessionProxyApplication } from '../proxy/browser-session-proxy'
import { cancelBrowserWebAuthnAccountRequestsForSession } from '../../webauthn/browser-webauthn-account-picker'
import { detachBrowserExtensionsFromProfileSession } from '../../extensions/profile-sessions/browser-extension-session-loader'

export async function retireFailedBrowserSessionProfile(
  partition: string,
  sess: Session
): Promise<void> {
  markCookieSessionRetired(sess)
  const retirement = retireProxySessionApplication(sess)
  try {
    clearBrowserSessionPartitionPolicies(partition, sess)
  } catch {
    // Best-effort policy cleanup must not skip retirement.
  }
  try {
    await retirement
  } catch {
    console.warn('[proxy] Failed to release proxy from browser partition', partition)
  }
}

/** Profile delete, after the registry has dropped it: unload extensions and clear its storage. */
export async function retireDeletedBrowserSessionProfile(
  profile: BrowserSessionProfile,
  beforeRetirement?: () => Promise<void> | undefined,
  pendingCookieRestore?: Promise<void> | null
): Promise<void> {
  await import('../../cookies/refresh/browser-cookie-import-record')
    .then(({ forgetCookieImportRecord }) => forgetCookieImportRecord(profile.partition))
    .catch(() => {})
  try {
    await beforeRetirement?.()
  } catch (error) {
    // Why: the profile is already deleted and persisted, so route cleanup stays best-effort.
    console.warn('[browser-session] Failed to retire route partitions for deleted profile', error)
  }
  await clearDeletedBrowserSessionProfile(profile, pendingCookieRestore)
}

async function clearDeletedBrowserSessionProfile(
  profile: BrowserSessionProfile,
  pendingCookieRestore?: Promise<void> | null
): Promise<void> {
  // Install permanent deny policies and request gate before materializing a deferred deleted
  // partition, so surviving service workers stay blocked even if storage cleanup fails.
  const warnReleaseFailed = (): void => {
    console.warn('[proxy] Failed to release proxy from browser partition', profile.partition)
  }
  let releaseStarted = false
  try {
    if (!isBrowserSessionPartitionConfigured(profile.partition)) {
      installBrowserSessionPartitionPoliciesSync(profile, {
        downloads: 'deny',
        permissions: 'deny',
        userAgentExceptions: false
      })
    }
    const sess = session.fromPartition(profile.partition)
    markCookieSessionRetired(sess)
    invalidateBrowserSessionProxyApplication(sess)
    // Synchronous network denial is set immediately; do not block storage cleanup on a stalled proxy probe.
    releaseStarted = true
    void retireProxySessionApplication(sess).catch(warnReleaseFailed)
  } catch {
    // Best-effort fail-closed guard; proceed with extension teardown and storage wipe.
  }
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
    markCookieSessionRetired(sess)
    forgetBrowserSessionPartitionConfiguration(profile.partition)
    retireBrowserSessionUserAgentPolicy(sess)
    invalidateBrowserSessionProxyApplication(sess)
    if (!releaseStarted) {
      void retireProxySessionApplication(sess).catch(warnReleaseFailed)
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
