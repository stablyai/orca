import { session, type Session } from 'electron'
import type { BrowserSessionProfile } from '../../../../shared/browser/workspaces/browser-workspace-types'
import { browserManager } from '../../guest-lifecycle/manager/browser-manager'
import { clearProxySessionCredentials } from '../../../network/proxy-settings'
import {
  applyProxyToBrowserSession,
  invalidateBrowserSessionProxyApplication
} from '../proxy/browser-session-proxy'
import { installBrowserSessionUserAgentPolicy } from '../../identity/requests/browser-session-ua'
import { getBrowserProcessUserAgentIdentity } from '../../identity/browser-process-user-agent'
import { clearBrowserWebAuthnAccessHandlers } from '../../webauthn/browser-webauthn-access'
import {
  handleWillDownload,
  handleDeniedWillDownload,
  type BrowserPartitionDownloadPolicy
} from '../../downloads/browser-session-download-policy'
import {
  denyRestrictedFileSystemAccess,
  handleRestrictedFileSystemAccess,
  installBrowserSessionPermissionHandlers,
  type BrowserSessionPermissionOptions
} from '../../site-settings/permissions/browser-session-permission-handlers'
import { registerBrowserSessionSitePermissions } from '../../site-settings/permissions/browser-site-permission-memory'

const configuredPartitions = new Set<string>()
const userAgentPolicyDisposerBySession = new WeakMap<Session, () => void>()

// Deny-all sessions (document previews) still let a page's Copy button work. Chromium asks for
// sanitized write only during a user gesture; other writes ask for clipboard-read, still denied.
function isGrantedInPermissionDenyingSession(permission: string): boolean {
  return permission === 'clipboard-sanitized-write'
}

export function retireBrowserSessionUserAgentPolicy(sess: Session): void {
  const dispose = userAgentPolicyDisposerBySession.get(sess)
  if (!dispose) {
    return
  }
  userAgentPolicyDisposerBySession.delete(sess)
  dispose()
}

function configureBrowserSessionUserAgentPolicy(sess: Session, installExceptions: boolean): void {
  sess.setUserAgent(getBrowserProcessUserAgentIdentity().userAgent)
  if (!installExceptions) {
    retireBrowserSessionUserAgentPolicy(sess)
    return
  }
  if (userAgentPolicyDisposerBySession.has(sess)) {
    return
  }
  userAgentPolicyDisposerBySession.set(
    sess,
    installBrowserSessionUserAgentPolicy(sess, (request) =>
      browserManager.resolveBrowserGuestRequestUserAgent(request)
    )
  )
}

/** Drop only the installer memo; retired-session guards remain fail-closed. */
export function forgetBrowserSessionPartitionConfiguration(partition: string): void {
  configuredPartitions.delete(partition)
}

export function isBrowserSessionPartitionConfigured(partition: string): boolean {
  return configuredPartitions.has(partition)
}

export type BrowserPartitionPermissionPolicy = 'browser' | 'deny'

export type BrowserSessionPartitionPolicyOptions = BrowserSessionPermissionOptions & {
  downloads?: BrowserPartitionDownloadPolicy
  permissions?: BrowserPartitionPermissionPolicy
  applyAppWideProxy?: boolean
  userAgentExceptions?: boolean
  /** False for a session that blocks all network itself, so no certificate exception can apply. */
  certificateRequestGuard?: boolean
}

/** Installs mandatory synchronous partition policies (UA, cert guard, permissions, downloads); throws synchronously on failure. */
export function installBrowserSessionPartitionPoliciesSync(
  profile: BrowserSessionProfile,
  options: Omit<BrowserSessionPartitionPolicyOptions, 'applyAppWideProxy'> = {}
): Session {
  const { partition } = profile
  const sess = session.fromPartition(partition)
  configureBrowserSessionUserAgentPolicy(sess, options.userAgentExceptions !== false)
  if (configuredPartitions.has(partition)) {
    return sess
  }

  if (options.certificateRequestGuard !== false) {
    browserManager.installCertificateRequestGuard(sess)
  }
  if (options?.permissions === 'deny') {
    sess.setPermissionRequestHandler((_webContents, permission, callback) =>
      callback(isGrantedInPermissionDenyingSession(permission))
    )
    sess.setPermissionCheckHandler((_webContents, permission) =>
      isGrantedInPermissionDenyingSession(permission)
    )
    clearBrowserWebAuthnAccessHandlers(sess)
  } else {
    installBrowserSessionPermissionHandlers(sess, profile, options)
  }
  sess.setDisplayMediaRequestHandler((_request, callback) => {
    callback({ video: undefined, audio: undefined })
  })
  sess.removeListener('will-download', handleWillDownload)
  sess.removeListener('will-download', handleDeniedWillDownload)
  sess.on(
    'will-download',
    options?.downloads === 'deny' ? handleDeniedWillDownload : handleWillDownload
  )
  sess.removeListener('file-system-access-restricted', denyRestrictedFileSystemAccess)
  sess.removeListener('file-system-access-restricted', handleRestrictedFileSystemAccess)
  sess.on(
    'file-system-access-restricted',
    options?.permissions === 'deny'
      ? denyRestrictedFileSystemAccess
      : handleRestrictedFileSystemAccess
  )
  configuredPartitions.add(partition)
  return sess
}

// Keep async so initialization errors reach callers through the returned promise.
export async function installBrowserSessionPartitionPolicies(
  profile: BrowserSessionProfile,
  options: BrowserSessionPartitionPolicyOptions = {}
): Promise<void> {
  const sess = installBrowserSessionPartitionPoliciesSync(profile, options)
  // Route partitions own a SOCKS policy that the app proxy must not overwrite.
  const proxyReady = (
    options.applyAppWideProxy === false ? Promise.resolve() : applyProxyToBrowserSession(sess)
  ).catch((error: unknown) => {
    clearProxySessionCredentials(sess)
    throw error
  })
  return proxyReady
}

export function restoreBrowserSessionPartitionPolicies(profile: BrowserSessionProfile): void {
  void installBrowserSessionPartitionPolicies(profile).catch(() => {
    console.warn('[proxy] Failed to apply proxy to browser partition', profile.partition)
  })
}

export function clearBrowserSessionPartitionPolicies(partition: string, sess: Session): void {
  // Electron Sessions outlive removed partitions; release their callbacks and listeners.
  invalidateBrowserSessionProxyApplication(sess)
  retireBrowserSessionUserAgentPolicy(sess)
  configuredPartitions.delete(partition)
  browserManager.removeCertificateRequestGuard(sess)
  sess.removeListener('will-download', handleWillDownload)
  sess.removeListener('will-download', handleDeniedWillDownload)
  sess.removeListener('file-system-access-restricted', denyRestrictedFileSystemAccess)
  sess.removeListener('file-system-access-restricted', handleRestrictedFileSystemAccess)
  clearBrowserWebAuthnAccessHandlers(sess)
  sess.setPermissionRequestHandler(null)
  sess.setPermissionCheckHandler(null)
  registerBrowserSessionSitePermissions(sess, null)
  sess.setDisplayMediaRequestHandler(null)
}
