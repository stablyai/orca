import { translate } from '@/i18n/i18n'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { getRuntimeEnvironmentRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { pairingEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { appStoreActions } from '@/store/actions'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { useAppStore } from '@/store/index'
import type {
  BrowserCookieImportExecutionResult,
  BrowserPageCookieImportRoute
} from '@/store/slices/browser/browser-slice-contract'
import { retainCookieImportExecutionHost } from '@/store/slices/browser/hosts/browser-host-state'
import { clientHostCookieImportTarget } from '@/store/slices/browser/profiles/browser-page-cookie-import-route'
import type { BrowserImportDestinationRoute } from '@/components/browser-pane/import/browser-data-import-model'
import { BROWSER_FAMILY_LABELS } from '../../../../../shared/browser/browser-family-labels'
import { browserCookieImportFailure } from '../../../../../shared/browser/cookies/browser-cookie-import-failure-copy'
import type {
  BrowserCookieRefreshOptions,
  BrowserCookieRefreshSource,
  BrowserCookieRefreshTarget
} from '../../../../../shared/browser/cookies/browser-cookie-refresh'
import type { BrowserCookieImportResult } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { errorMessage } from '../../../../../shared/errors/error-message'
import { hasRuntimeRpcErrorCode } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'
import { notifyCookieRefreshSourcesChanged } from './browser-cookie-refresh-events'

export type BrowserCookieRefreshRoute = {
  profileId: string
  pageRoute?: BrowserPageCookieImportRoute
  destinationRoute?: BrowserImportDestinationRoute
}

export type CookieRefreshSnapshot = {
  source: BrowserCookieRefreshSource
  target: BrowserCookieRefreshTarget
  hostId: ExecutionHostId
  hostLabel: string
  machine: 'client' | 'remote'
}

const SHORT_FAMILY_LABELS: Partial<Record<string, string>> = { chrome: 'Chrome', edge: 'Edge' }

export function formatCookieRefreshSourceLabel(
  source: Pick<BrowserCookieRefreshSource, 'browserFamily' | 'profileName'>,
  short = false
): string {
  const family =
    (short ? SHORT_FAMILY_LABELS[source.browserFamily] : undefined) ??
    BROWSER_FAMILY_LABELS[source.browserFamily] ??
    source.browserFamily
  return source.profileName ? `${family} (${source.profileName})` : family
}

export const cookieRefreshRouteKey = ({
  profileId,
  pageRoute,
  destinationRoute
}: BrowserCookieRefreshRoute): string =>
  pageRoute?.kind === 'ssh'
    ? `ssh:${pageRoute.sshTargetId}:${profileId}`
    : pageRoute?.kind === 'client-host'
      ? `client-host:${pageRoute.environmentId}:${pageRoute.browserPageId}:${profileId}`
      : destinationRoute?.kind === 'ssh'
        ? `ssh:${destinationRoute.sshTargetId}:${profileId}`
        : destinationRoute?.kind === 'remote-runtime'
          ? `runtime:${destinationRoute.environmentId}:${profileId}`
          : `local:${profileId}`

export const refreshEnvironmentId = (route: BrowserCookieRefreshRoute): string | null =>
  route.pageRoute?.kind === 'client-host'
    ? route.pageRoute.environmentId
    : route.destinationRoute?.kind === 'remote-runtime'
      ? route.destinationRoute.environmentId
      : null

function resolveRefreshRoute(
  route: BrowserCookieRefreshRoute
): Omit<CookieRefreshSnapshot, 'source' | 'machine'> {
  const { profileId, pageRoute, destinationRoute } = route
  const state = useAppStore.getState()
  const ssh =
    pageRoute?.kind === 'ssh'
      ? pageRoute
      : destinationRoute?.kind === 'ssh'
        ? destinationRoute
        : null
  if (ssh) {
    return {
      target: { profileId, sshTargetId: ssh.sshTargetId },
      hostId: toSshExecutionHostId(ssh.sshTargetId),
      hostLabel: ssh.hostLabel
    }
  }
  const envId = refreshEnvironmentId(route)
  const hostId = envId ? toRuntimeExecutionHostId(envId) : LOCAL_EXECUTION_HOST_ID
  return {
    target: envId
      ? clientHostCookieImportTarget(
          state,
          envId,
          profileId,
          pageRoute?.kind === 'client-host' ? pageRoute : undefined
        )
      : { profileId },
    hostId,
    hostLabel: selectExecutionHostDisplayLabel(state, hostId)
  }
}

export async function readBrowserCookieRefreshSource(
  route: BrowserCookieRefreshRoute
): Promise<CookieRefreshSnapshot | null> {
  try {
    const resolved = resolveRefreshRoute(route)
    const { target } = resolved
    const desktop = await window.api.browser.sessionCookieRefreshSource(target)
    if (desktop !== null) {
      return desktop.source ? { ...resolved, source: desktop.source, machine: 'client' } : null
    }
    const { environmentId, pairingRevision, browserPageId } = target
    if (!environmentId || browserPageId || pairingRevision == null) {
      return null
    }
    const { source } = await callRuntimeRpc<{ source: BrowserCookieRefreshSource | null }>(
      { kind: 'environment', environmentId },
      'browser.profileCookieRefreshSource',
      { profileId: target.profileId },
      {
        background: true,
        timeoutMs: 15_000,
        expectedEnvironmentPairingRevision: pairingRevision
      }
    )
    return source ? { ...resolved, source, machine: 'remote' } : null
  } catch {
    return null
  }
}

function serverCantRefresh() {
  return {
    ok: false as const,
    reason: translate(
      'browser.cookieRefresh.errors.serverCantRefresh',
      'Update Orca on this server to refresh imported cookies.'
    )
  }
}

export async function runBrowserCookieRefresh(
  { target, hostId, hostLabel, machine }: CookieRefreshSnapshot,
  options: BrowserCookieRefreshOptions
): Promise<BrowserCookieImportExecutionResult> {
  const finish = (res: BrowserCookieImportResult) => {
    if (
      res.ok ||
      res.reasonCode === 'noRefreshSource' ||
      res.reasonCode === 'connectionEnded' ||
      res.reasonCode === 'serverRepaired'
    ) {
      notifyCookieRefreshSourcesChanged()
    }
    return retainCookieImportExecutionHost(res, hostId, hostLabel, machine)
  }
  const { environmentId, pairingRevision } = target
  if (
    environmentId &&
    pairingRevision !== null &&
    pairingRevision !== getRuntimeEnvironmentRevision(pairingEnvironmentId(environmentId))
  ) {
    return finish(browserCookieImportFailure('serverRepaired'))
  }
  // Older servers would ignore a revision and refresh whichever record is current.
  if (!options.recordRevision) {
    return finish(serverCantRefresh())
  }
  try {
    let result: BrowserCookieImportResult
    if (machine === 'client') {
      result =
        (await window.api.browser.sessionRefreshCookies({ ...target, ...options })) ??
        browserCookieImportFailure('connectionEnded')
    } else if (environmentId && !target.browserPageId && pairingRevision != null) {
      result = await callRuntimeRpc<BrowserCookieImportResult>(
        { kind: 'environment', environmentId },
        'browser.profileRefreshCookies',
        { profileId: target.profileId, ...options },
        { timeoutMs: 30_000, expectedEnvironmentPairingRevision: pairingRevision }
      ).catch((error: unknown) => {
        if (!hasRuntimeRpcErrorCode(error, 'method_not_found')) {
          throw error
        }
        return serverCantRefresh()
      })
    } else {
      return finish(browserCookieImportFailure('noRefreshSource'))
    }
    if (result.ok) {
      if (machine === 'client') {
        appStoreActions.recordFeatureInteraction('cookie-import')
      }
      await appStoreActions.fetchBrowserSessionProfiles(hostId).catch(() => {})
    }
    return finish(result)
  } catch (error) {
    return finish({ ok: false as const, reason: errorMessage(error) })
  }
}
