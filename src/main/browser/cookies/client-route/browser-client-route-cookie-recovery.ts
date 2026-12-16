import { replaceRouteCookieNotice } from './browser-route-cookie-notices'
import { randomUUID } from 'node:crypto'
import { toRuntimeExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { webContents } from 'electron'
import { parseBrowserNetworkExecutionHostKey } from '../../../../shared/browser/client-hosting/browser-network-execution-host'
import type { BrowserRouteCookieFailure } from '../../../../shared/browser/cookies/browser-route-cookie-recovery'
import type { BrowserClientPageCommandExecutorDependencies } from '../../client-pages/execution/browser-client-page-command-executor-dependencies'
import { getPairedRuntimeBrowserClientRouteIdentity } from '../../client-hosts/lifecycle/paired-runtime-browser-client-host-state'
import { currentBrowserRoutePartitionBindingStore } from '../../routing/partitions/browser-route-partition-binding-runtime'
import { isBrowserRoutePartitionRetiring } from '../../routing/partitions/browser-route-partition-retirement-gate'
import {
  clientHostCookieTargetKey,
  readCookieTargetEpoch
} from '../refresh/browser-cookie-import-record'
import { clearRoutePartitionCookies } from '../route-partition/browser-route-partition-cookie-clear'
import { readSessionCookieRestoreDetail } from '../session-restore/browser-session-cookie-save-now'
import { clearVerifiedClientProfile } from './browser-client-route-cookie-clear'
import { boundRoutePartition } from './browser-client-route-cookie-import'

type Failure = Parameters<
  NonNullable<BrowserClientPageCommandExecutorDependencies['onCookieRestoreFailure']>
>[0]
type Recovery = {
  rendererWebContentsId: number
  environmentId: string
  profileId: string
  partition: string
  fingerprint: string
  failureId: string
  hostEpoch: number
  native: boolean
}

// No guest exists yet. Keep the failed binding in main, never accept a partition from the renderer.
const recoveries = new Map<string, Recovery>()

export function reportClientRouteCookieFailure(
  { environmentId, environmentLabel }: { environmentId: string; environmentLabel: string },
  failure: Failure
): void {
  const { error, rendererWebContentsId, profileId, profileLabel } = failure
  const renderer = webContents.fromId(rendererWebContentsId)
  const identity = getPairedRuntimeBrowserClientRouteIdentity(environmentId)
  if (!renderer || identity?.authorityConnectionIdentity !== failure.authorityConnectionIdentity) {
    return
  }
  const route = parseBrowserNetworkExecutionHostKey(failure.executionHostKey)
  const hostLabel =
    route.kind === 'native'
      ? environmentLabel
      : `${environmentLabel} / ${route.kind === 'ssh' ? route.targetId : route.distro}`
  const { partition, bindingFingerprint } = error.binding
  if (
    error.recoveryId &&
    readSessionCookieRestoreDetail(partition).recoveryId !== error.recoveryId
  ) {
    return
  }
  const recoveryId = error.recoveryId ? randomUUID() : undefined
  const hostKey = clientHostCookieTargetKey(environmentId)
  const jarId = replaceRouteCookieNotice(
    partition,
    rendererWebContentsId,
    () => {
      if (recoveryId) {
        recoveries.delete(recoveryId)
      }
    },
    hostKey
  )
  const notice: BrowserRouteCookieFailure = {
    jarId,
    code: error.code,
    hostLabel,
    profileId,
    profileLabel
  }
  if (recoveryId && error.recoveryId) {
    recoveries.set(recoveryId, {
      rendererWebContentsId,
      environmentId,
      profileId,
      partition,
      fingerprint: bindingFingerprint,
      failureId: error.recoveryId,
      hostEpoch: readCookieTargetEpoch(hostKey),
      native: route.kind === 'native'
    })
    notice.recoveryId = recoveryId
  }
  renderer.send('browser:session:routeCookieFailure', notice)
}

export async function recoverClientRouteCookies(
  recoveryId: string,
  rendererWebContentsId: number
): Promise<boolean> {
  const target = recoveries.get(recoveryId)
  if (!target || target.rendererWebContentsId !== rendererWebContentsId) {
    return false
  }
  recoveries.delete(recoveryId)
  const { environmentId, profileId, partition } = target
  const identity = getPairedRuntimeBrowserClientRouteIdentity(environmentId)
  if (
    !identity ||
    readCookieTargetEpoch(clientHostCookieTargetKey(environmentId)) !== target.hostEpoch ||
    isBrowserRoutePartitionRetiring(partition) ||
    currentBrowserRoutePartitionBindingStore().get(partition) !== target.fingerprint ||
    readSessionCookieRestoreDetail(partition).recoveryId !== target.failureId
  ) {
    return false
  }
  if (target.native) {
    return (
      boundRoutePartition(identity, profileId) === partition &&
      (await clearVerifiedClientProfile(environmentId, profileId, identity)) === true
    )
  }
  // SSH and WSL behind a server have independent page jars and no profile-level import badge.
  await clearRoutePartitionCookies(partition, { hostId: toRuntimeExecutionHostId(environmentId) })
  return true
}
