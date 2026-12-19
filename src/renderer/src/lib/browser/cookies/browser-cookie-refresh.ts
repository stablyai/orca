import { translate } from '@/i18n/i18n'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  captureRuntimeEnvironmentRequestRevision,
  getRuntimeEnvironmentRevision,
  resolveContinuedRuntimeEnvironmentRevision
} from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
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

export type CookieRefreshPairingRevision = ReturnType<
  typeof captureRuntimeEnvironmentRequestRevision
>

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

const refreshEnvironmentId = (route: BrowserCookieRefreshRoute): string | null =>
  route.pageRoute?.kind === 'client-host'
    ? route.pageRoute.environmentId
    : route.destinationRoute?.kind === 'remote-runtime'
      ? route.destinationRoute.environmentId
      : null

export const captureCookieRefreshPairingRevision = (
  route: BrowserCookieRefreshRoute
): CookieRefreshPairingRevision | undefined => {
  const envId = refreshEnvironmentId(route)
  return envId ? captureRuntimeEnvironmentRequestRevision(envId) : undefined
}

function resolveRefreshRoute(route: BrowserCookieRefreshRoute): {
  target: BrowserCookieRefreshTarget
  hostId: ExecutionHostId
  hostLabel: string
  fallbackEnvironmentId: string | null
} {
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
      hostLabel: ssh.hostLabel,
      fallbackEnvironmentId: null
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
    hostLabel: selectExecutionHostDisplayLabel(state, hostId),
    fallbackEnvironmentId: envId && pageRoute?.kind !== 'client-host' ? envId : null
  }
}

export async function readBrowserCookieRefreshSource(
  route: BrowserCookieRefreshRoute
): Promise<BrowserCookieRefreshSource | null> {
  const { target, fallbackEnvironmentId } = resolveRefreshRoute(route)
  try {
    const desktop = await window.api.browser.sessionCookieRefreshSource(target)
    if (desktop !== null || !fallbackEnvironmentId) {
      return desktop?.source ?? null
    }
    const response = await callRuntimeRpc<{ source: BrowserCookieRefreshSource | null }>(
      { kind: 'environment', environmentId: fallbackEnvironmentId },
      'browser.profileCookieRefreshSource',
      { profileId: route.profileId },
      {
        background: true,
        timeoutMs: 15_000,
        expectedEnvironmentPairingRevision: captureCookieRefreshPairingRevision(route)
      }
    )
    return response.source ?? null
  } catch {
    return null
  }
}

export async function runBrowserCookieRefresh(
  route: BrowserCookieRefreshRoute,
  options: {
    includeChanged?: boolean
    expectedPairingRevision?: CookieRefreshPairingRevision
  } = {}
): Promise<BrowserCookieImportExecutionResult> {
  const { target, hostId, hostLabel, fallbackEnvironmentId } = resolveRefreshRoute(route)
  const includeChanged = options.includeChanged === true
  const pairingRevision =
    options.expectedPairingRevision ?? captureCookieRefreshPairingRevision(route)
  let ranOnClient = true
  const finish = (res: BrowserCookieImportResult) =>
    retainCookieImportExecutionHost(res, hostId, hostLabel, ranOnClient ? 'client' : 'remote')
  const envId = refreshEnvironmentId(route)
  if (
    envId &&
    options.expectedPairingRevision !== undefined &&
    resolveContinuedRuntimeEnvironmentRevision(envId, options.expectedPairingRevision) !==
      getRuntimeEnvironmentRevision(envId)
  ) {
    return finish(browserCookieImportFailure('connectionEnded'))
  }
  try {
    const desktop = await window.api.browser.sessionRefreshCookies({ ...target, includeChanged })
    if (desktop === null && fallbackEnvironmentId) {
      ranOnClient = false
    }
    const result: BrowserCookieImportResult =
      desktop !== null
        ? desktop
        : fallbackEnvironmentId
          ? await callRuntimeRpc<BrowserCookieImportResult>(
              { kind: 'environment', environmentId: fallbackEnvironmentId },
              'browser.profileRefreshCookies',
              { profileId: route.profileId, includeChanged },
              { timeoutMs: 30_000, expectedEnvironmentPairingRevision: pairingRevision }
            ).catch((error: unknown) => {
              if (!hasRuntimeRpcErrorCode(error, 'method_not_found')) {
                throw error
              }
              return {
                ok: false as const,
                reason: translate(
                  'browser.cookieRefresh.errors.serverCantRefresh',
                  'Update Quibo on this server to refresh imported cookies.'
                )
              }
            })
          : browserCookieImportFailure('noRefreshSource')
    if (result.ok) {
      if (ranOnClient) {
        useAppStore.getState().recordFeatureInteraction?.('cookie-import')
      }
      await useAppStore
        .getState()
        .fetchBrowserSessionProfiles(hostId)
        .catch(() => {})
      notifyCookieRefreshSourcesChanged()
    }
    return finish(result)
  } catch (error) {
    return finish({ ok: false as const, reason: errorMessage(error) })
  }
}
