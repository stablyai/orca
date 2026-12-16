import { releaseBrowserRouteSessionPolicyOwnership } from './browser-route-session-policy'
import { session } from 'electron'
import type { BrowserSessionProfile } from '../../../../shared/browser/workspaces/browser-workspace-types'
import type { BrowserSessionPermissionOptions } from '../../site-settings/permissions/browser-session-permission-handlers'
import { isBrowserRoutePartition } from '../partitions/browser-route-identity'
import {
  clearBrowserSessionPartitionPolicies,
  installBrowserSessionPartitionPolicies
} from '../../sessions/partition-policies/browser-session-partition-policies'
import { whenBrowserRoutePartitionCookiesReady } from '../../cookies/session-restore/browser-session-cookie-route-restore'

export async function installBrowserRoutePartitionPolicies(
  profile: BrowserSessionProfile,
  partition: string,
  {
    sitePermissions,
    clipboardRead,
    retryWait
  }: Pick<BrowserSessionPermissionOptions, 'sitePermissions' | 'clipboardRead'> & {
    retryWait?: boolean
  } = {}
): Promise<void> {
  if (!isBrowserRoutePartition(partition)) {
    throw new Error('browser_route_partition_profile_unavailable')
  }
  await Promise.all([
    installBrowserSessionPartitionPolicies(
      { ...profile, partition },
      { applyAppWideProxy: false, fileSystemAccess: false, sitePermissions, clipboardRead }
    ),
    // Gate route partition admission on bounded cookie restoration so timeout/failure surfaces as retryable.
    whenBrowserRoutePartitionCookiesReady(partition, { retryWait })
  ])
}

export function clearBrowserRoutePartitionPolicies(partition: string): void {
  if (!isBrowserRoutePartition(partition)) {
    return
  }
  releaseBrowserRouteSessionPolicyOwnership(partition)
  const sess = session.fromPartition(partition)
  clearBrowserSessionPartitionPolicies(partition, sess)
}
