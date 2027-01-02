import { useCallback, useMemo, useRef, useState } from 'react'
import { useAppStore } from '@/store'
import { getExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { resolveSshWorkspaceBrowserRouteEligibility } from '@/lib/browser/workspace/ssh-workspace-browser-route-eligibility'
import {
  selectExecutionHostDisplayLabel,
  selectWorktreeHostDisplayLabel
} from '@/runtime/hosts/display/execution-host-display-label'
import { desktopBrowserPickerSources } from '@/lib/browser/profiles/browser-picker-sources'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import type {
  BrowserPageCookieImportRoute,
  BrowserSlice
} from '@/store/slices/browser/browser-slice-contract'

type BrowserPageCookieImport = Pick<BrowserSlice, 'detectedBrowsers' | 'detectedBrowsersLoaded'> & {
  fetchDetectedBrowsers: () => Promise<boolean>
  /** The page's own jar, whatever host Settings › Browser shows. */
  pageRoute: BrowserPageCookieImportRoute
}

type Browsers = BrowserSlice['detectedBrowsers']
const EMPTY_DETECTED_BROWSERS: Browsers = []

/** A server's page this desktop hosts; its import fills that page's jar. */
export type BrowserClientHostedCookieImportPage = { environmentId: string; browserPageId: string }

/**
 * Where a page's cookie import lands and which browsers it offers. Pages mount only once
 * SshRoutedBrowserPageGate has verified the route, so an eligible host is the page's jar. Every
 * page imports this desktop's browsers, even when Settings › Browser shows a paired server.
 */
export function useBrowserPageCookieImport(
  worktreeId: string,
  clientHostedPage: BrowserClientHostedCookieImportPage | null = null
): BrowserPageCookieImport {
  const sshTargetId = useAppStore((s) => {
    if (clientHostedPage) {
      return null
    }
    const eligibility = resolveSshWorkspaceBrowserRouteEligibility(
      getExecutionHostIdForWorktree(s, worktreeId),
      s.settings,
      s.runtimeEnvironments
    )
    return eligibility?.eligible ? eligibility.targetId : null
  })
  const environmentId = clientHostedPage?.environmentId ?? null
  const browserPageId = clientHostedPage?.browserPageId ?? null
  const hostLabel = useAppStore((s) => {
    if (environmentId) {
      return selectExecutionHostDisplayLabel(s, toRuntimeExecutionHostId(environmentId))
    }
    return sshTargetId ? (selectWorktreeHostDisplayLabel(s, worktreeId) ?? sshTargetId) : null
  })
  const cookiesOnly = Boolean(environmentId && browserPageId)
  const [detected, setDetected] = useState<{ cookiesOnly: boolean; browsers: Browsers } | null>(
    null
  )
  const desktopBrowsers = detected?.cookiesOnly === cookiesOnly ? detected.browsers : null
  const inFlightRef = useRef<{ cookiesOnly: boolean; task: Promise<Browsers | null> } | null>(null)
  // Not the store's list: that follows the Settings host, which may be a paired server.
  const fetchDesktopBrowsers = useCallback(async (): Promise<boolean> => {
    const active = inFlightRef.current
    if (active?.cookiesOnly === cookiesOnly) {
      return (await active.task) !== null
    }
    const task = desktopBrowserPickerSources(desktopBrowsers, cookiesOnly).catch(
      () => desktopBrowsers
    )
    inFlightRef.current = { cookiesOnly, task }
    const browsers = await task
    if (inFlightRef.current?.task === task) {
      inFlightRef.current = null
      if (browsers && browsers !== desktopBrowsers) {
        setDetected({ cookiesOnly, browsers })
      }
    }
    return browsers !== null
  }, [desktopBrowsers, cookiesOnly])
  const pageRoute = useMemo((): BrowserPageCookieImportRoute => {
    if (environmentId && browserPageId) {
      return {
        kind: 'client-host',
        environmentId,
        browserPageId,
        hostLabel: hostLabel ?? environmentId
      }
    }
    return sshTargetId && hostLabel ? { kind: 'ssh', sshTargetId, hostLabel } : { kind: 'local' }
  }, [environmentId, browserPageId, sshTargetId, hostLabel])
  return {
    pageRoute,
    detectedBrowsers: desktopBrowsers ?? EMPTY_DETECTED_BROWSERS,
    detectedBrowsersLoaded: desktopBrowsers !== null,
    fetchDetectedBrowsers: fetchDesktopBrowsers
  }
}
