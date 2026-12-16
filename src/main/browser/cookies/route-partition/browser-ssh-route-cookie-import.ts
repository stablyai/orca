import type { BrowserCookieImportResult } from '../../../../shared/browser/workspaces/browser-workspace-types'
import { toSshExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  browserCookieImportFailure,
  type BrowserCookieImportFailure
} from '../../../../shared/browser/cookies/browser-cookie-import-failure-copy'
import { getSshTargetRegistryStore } from '../../../ssh/targets/ssh-target-registry'
import { browserSessionRegistry } from '../../sessions/profiles/browser-session-registry'
import { preparedLocalSshBrowserPartition } from '../../routing/local-host-partitions/local-ssh-browser-partitions'
import {
  bindLocalSshBrowserPartition,
  boundLocalSshBrowserPartition
} from '../../routing/local-host-partitions/local-ssh-browser-partition-bindings'
import {
  readCookieImportPartitionGeneration,
  readCookieTargetEpoch,
  sshCookieTargetKey,
  sshHostCookieTargetKey
} from '../refresh/browser-cookie-import-record'
import {
  recordClientRouteCookieImportSource,
  sshCookieImportRoute
} from '../client-route/client-route-cookie-import-source-store'
import type { DetectedBrowser } from '../sources/browser-cookie-source-profiles'
import { shouldUpdateCookieImportBadge } from '../imports/cookie-import-transaction'
import type { CookieImportOptions } from '../imports/cookie-import-contracts'
import {
  browserCookieImportSource,
  cookieFileImportSource,
  importIntoRoutePartition,
  type RouteCookieImportSource
} from './browser-route-partition-cookie-import'

/** A page routed through an SSH host: its cookies live in that host's jar, not the profile's. */
export type SshRouteCookieImportTarget = {
  sshTargetId: string
  browserProfileId: string
  /** A configured host's jar can be filled from Settings before any of its pages opens. */
  targetRegistered?: boolean
  /** Optional live check so removing the SSH target while picking/discovering blocks binding. */
  isTargetRegistered?: () => Promise<boolean>
  /** Optional pre-captured partition generation and target epochs from an outer entry point. */
  expectedPartition?: string | null
  expectedProfilePartition?: string
  expectedGeneration?: number
  expectedTargetEpoch?: number
  expectedHostEpoch?: number
}

export function importCookiesIntoSshRoutePartition(
  request: SshRouteCookieImportTarget & {
    browserFamily: string
    browserProfile?: string
    detectedBrowser?: DetectedBrowser
    cookieImportOptions?: CookieImportOptions
  }
): Promise<BrowserCookieImportResult> {
  return importIntoSshRoutePartition(
    {
      ...request,
      expectedGeneration:
        request.expectedGeneration ?? request.cookieImportOptions?.expectedGeneration
    },
    async () => browserCookieImportSource(request)
  )
}

export function importCookieFileIntoSshRoutePartition(
  target: SshRouteCookieImportTarget,
  pickFile: () => Promise<string | null>
): Promise<BrowserCookieImportResult> {
  return importIntoSshRoutePartition(target, () => cookieFileImportSource(pickFile))
}

async function importIntoSshRoutePartition(
  target: SshRouteCookieImportTarget,
  resolveSource: () => Promise<RouteCookieImportSource | BrowserCookieImportFailure>
): Promise<BrowserCookieImportResult> {
  const profile = browserSessionRegistry.getProfile(target.browserProfileId)
  if (
    !profile ||
    (target.expectedProfilePartition && profile.partition !== target.expectedProfilePartition)
  ) {
    return browserCookieImportFailure('profileNotFound')
  }
  const targetKey = sshCookieTargetKey(target.sshTargetId, target.browserProfileId)
  const hostKey = sshHostCookieTargetKey(target.sshTargetId)
  const entryTargetEpoch = target.expectedTargetEpoch ?? readCookieTargetEpoch(targetKey)
  const entryHostEpoch = target.expectedHostEpoch ?? readCookieTargetEpoch(hostKey)
  const registration = getSshTargetRegistryStore()?.getTarget(target.sshTargetId)
  const hasSameRegistration = (): boolean => {
    if (!registration) {
      return true
    }
    const live = getSshTargetRegistryStore()?.getTarget(target.sshTargetId)
    return !!live && live.generation === registration.generation
  }
  const isEpochCurrent = (): boolean =>
    hasSameRegistration() &&
    browserSessionRegistry.getProfile(target.browserProfileId)?.partition === profile.partition &&
    readCookieTargetEpoch(targetKey) === entryTargetEpoch &&
    readCookieTargetEpoch(hostKey) === entryHostEpoch
  const readExistingPartition = (): string | null =>
    preparedLocalSshBrowserPartition(target.sshTargetId, target.browserProfileId) ??
    boundLocalSshBrowserPartition(target.sshTargetId, target.browserProfileId)
  const initialPartition = readExistingPartition()
  if (target.expectedPartition !== undefined && target.expectedPartition !== initialPartition) {
    return browserCookieImportFailure('sshHostDisconnected')
  }
  const expectedGeneration =
    target.expectedGeneration ??
    (initialPartition ? readCookieImportPartitionGeneration(initialPartition) : undefined)
  let targetStillRegistered =
    target.targetRegistered ?? (await target.isTargetRegistered?.()) ?? false
  if (!isEpochCurrent() || readExistingPartition() !== initialPartition) {
    return browserCookieImportFailure('sshHostDisconnected')
  }
  // Refuse before the file picker opens: an unknown host has no jar to fill. Binding waits for a
  // chosen source, since a new binding can evict another jar.
  if (
    !targetStillRegistered &&
    preparedLocalSshBrowserPartition(target.sshTargetId, target.browserProfileId) === null
  ) {
    return browserCookieImportFailure('sshHostDisconnected')
  }
  const imported = await importIntoRoutePartition(
    {
      peekPartition: readExistingPartition,
      expectedGeneration,
      isEpochCurrent,
      isTargetLive: async () => {
        if (!isEpochCurrent()) {
          return false
        }
        if (
          preparedLocalSshBrowserPartition(target.sshTargetId, target.browserProfileId) !== null
        ) {
          return true
        }
        if (target.isTargetRegistered) {
          targetStillRegistered = await target.isTargetRegistered()
        }
        return targetStillRegistered
      },
      bindPartition: () => {
        if (!isEpochCurrent()) {
          return null
        }
        return (
          preparedLocalSshBrowserPartition(target.sshTargetId, target.browserProfileId) ??
          (targetStillRegistered
            ? bindLocalSshBrowserPartition(target.sshTargetId, target.browserProfileId)
            : null)
        )
      },
      currentPartition: readExistingPartition,
      routeChanged: () => browserCookieImportFailure('sshHostDisconnected')
    },
    resolveSource
  )
  if (!imported.ok) {
    return imported
  }
  const generationStillValid = imported.isCurrent
  if (!generationStillValid()) {
    return { ok: false, reason: 'Import was canceled.' }
  }
  const { importedCookies, refresh } = imported.result.summary
  if (shouldUpdateCookieImportBadge(imported.result.summary)) {
    await recordClientRouteCookieImportSource({
      partition: imported.partition,
      route: sshCookieImportRoute(target.sshTargetId),
      profileId: target.browserProfileId,
      source: { ...imported.source.badge, importedAt: Date.now() },
      isAuthorized: generationStillValid
    })
    if (!generationStillValid()) {
      return { ok: false, reason: 'Import was canceled.' }
    }
  }
  if (importedCookies > 0 || refresh?.recordRevision) {
    browserSessionRegistry.onProfilesChanged?.(toSshExecutionHostId(target.sshTargetId))
  }
  return { ...imported.result, profileId: target.browserProfileId }
}
