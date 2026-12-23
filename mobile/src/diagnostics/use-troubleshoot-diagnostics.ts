import { useCallback, useEffect, useRef, useState } from 'react'
import type { HostInstance } from 'react-native'
import { Platform } from 'react-native'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { loadHostCatalog, loadHosts } from '../host-catalog/host-store'
import {
  startDiagnosticFetchTimeout,
  type DiagnosticFetchTimeout
} from './diagnostic-fetch-timeout'
import { formatEndpoint, testHostReachability, unreachableHostDetail } from './host-reachability'
import type { CheckResult, DiagnosticStatus } from './troubleshoot-view'

const INTERNET_CHECK_URL = 'https://orca.dev/robots.txt'
const INTERNET_CHECK_ORIGIN = 'https://orca.dev'
const INTERNET_CHECK_PATH = '/robots.txt'

// Reject redirects and captive-portal/firewall 200 pages; React Native's XHR follows redirects without setting resp.redirected.
async function isValidInternetCheckResponse(resp: Response): Promise<boolean> {
  if (resp.status !== 200 || resp.redirected) {
    return false
  }
  if (resp.url) {
    try {
      const resolved = new URL(resp.url)
      if (resolved.origin !== INTERNET_CHECK_ORIGIN || resolved.pathname !== INTERNET_CHECK_PATH) {
        return false
      }
    } catch {
      return false
    }
  }
  const contentType = resp.headers?.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase()
  if (contentType !== 'text/plain') {
    return false
  }
  const body = await resp.text()
  return /^user-agent:/im.test(body)
}

export function useTroubleshootDiagnostics() {
  const t = useMobileTranslation()
  const [diagnosticStatus, setDiagnosticStatus] = useState<DiagnosticStatus>('idle')
  const [checks, setChecks] = useState<CheckResult[]>([])
  const [hostEndpoints, setHostEndpoints] = useState<string[]>([])
  const abortRef = useRef(false)
  const diagnosticRunRef = useRef(0)
  const activeInternetCheckRef = useRef<DiagnosticFetchTimeout | null>(null)

  useEffect(() => {
    let disposed = false
    const initialRunId = diagnosticRunRef.current
    void loadHostCatalog().then(
      (hosts) => {
        if (!disposed && diagnosticRunRef.current === initialRunId) {
          setHostEndpoints(hosts.map((host) => host.endpoint))
        }
      },
      () => {
        // Keep default advice when the saved host catalog cannot be read.
      }
    )
    return () => {
      disposed = true
    }
  }, [])

  const rootRef = useCallback((node: HostInstance | null): void => {
    if (node !== null) {
      return
    }
    // Cancel diagnostics when the route detaches; a run can outlive the screen.
    abortRef.current = true
    diagnosticRunRef.current += 1
    activeInternetCheckRef.current?.dispose()
    activeInternetCheckRef.current = null
  }, [])

  const runDiagnostics = useCallback(async () => {
    const runId = diagnosticRunRef.current + 1
    diagnosticRunRef.current = runId
    abortRef.current = false
    activeInternetCheckRef.current?.dispose()
    activeInternetCheckRef.current = null
    setDiagnosticStatus('running')
    setChecks([])

    const results: CheckResult[] = []
    const isCurrentRun = () => !abortRef.current && diagnosticRunRef.current === runId

    try {
      const [hosts, catalog] = await Promise.all([loadHosts(), loadHostCatalog()])
      if (!isCurrentRun()) {
        return
      }
      setHostEndpoints(catalog.map((host) => host.endpoint))
      results.push(
        hosts.length > 0
          ? {
              label: t('diagnostics.useTroubleshootDiagnostics.pairedHosts', 'Paired hosts'),
              status: 'pass',
              detail: t('diagnostics.useTroubleshootDiagnostics.pairedCount', '{{count}} paired', {
                count: hosts.length
              })
            }
          : {
              label: t('diagnostics.useTroubleshootDiagnostics.pairedHosts', 'Paired hosts'),
              status: 'fail',
              detail: t(
                'diagnostics.useTroubleshootDiagnostics.noPairedHosts',
                'None — scan a QR to pair'
              )
            }
      )
    } catch {
      results.push({
        label: t('diagnostics.useTroubleshootDiagnostics.pairedHosts', 'Paired hosts'),
        status: 'warn',
        detail: t(
          'diagnostics.useTroubleshootDiagnostics.hostDataFailed',
          'Could not read host data'
        )
      })
    }

    if (!isCurrentRun()) {
      return
    }
    setChecks([...results])

    const internetCheck = startDiagnosticFetchTimeout(5000)
    activeInternetCheckRef.current = internetCheck
    try {
      const resp = await fetch(INTERNET_CHECK_URL, {
        redirect: 'manual',
        cache: 'no-store',
        signal: internetCheck.signal
      })
      if (!isCurrentRun()) {
        return
      }
      const connected = await isValidInternetCheckResponse(resp)
      if (!isCurrentRun()) {
        return
      }
      results.push(
        connected
          ? {
              label: t('diagnostics.useTroubleshootDiagnostics.internet', 'Internet'),
              status: 'pass',
              detail: t('diagnostics.useTroubleshootDiagnostics.connected', 'Connected')
            }
          : {
              label: t('diagnostics.useTroubleshootDiagnostics.internet', 'Internet'),
              status: 'warn',
              detail: t(
                'diagnostics.useTroubleshootDiagnostics.unexpectedResponse',
                'Unexpected response'
              )
            }
      )
    } catch {
      if (!isCurrentRun()) {
        return
      }
      results.push({
        label: t('diagnostics.useTroubleshootDiagnostics.internet', 'Internet'),
        status: 'fail',
        detail: t('diagnostics.useTroubleshootDiagnostics.noConnection', 'No connection')
      })
    } finally {
      internetCheck.dispose()
      if (activeInternetCheckRef.current === internetCheck) {
        activeInternetCheckRef.current = null
      }
    }

    if (!isCurrentRun()) {
      return
    }
    setChecks([...results])

    try {
      const hosts = await loadHosts()
      for (const host of hosts) {
        if (!isCurrentRun()) {
          return
        }
        const reachable = await testHostReachability(host.endpoint)
        if (!isCurrentRun()) {
          return
        }
        results.push({
          label: host.name,
          status: reachable ? 'pass' : 'fail',
          detail: reachable
            ? t('diagnostics.useTroubleshootDiagnostics.reachable', 'Reachable at {{endpoint}}', {
                endpoint: formatEndpoint(host.endpoint)
              })
            : unreachableHostDetail(host.endpoint)
        })
        setChecks([...results])
      }
    } catch {
      results.push({
        label: t('diagnostics.useTroubleshootDiagnostics.hosts', 'Hosts'),
        status: 'warn',
        detail: t('diagnostics.useTroubleshootDiagnostics.hostTestFailed', 'Could not test')
      })
    }

    if (!isCurrentRun()) {
      return
    }

    results.push({
      label: t('diagnostics.useTroubleshootDiagnostics.platform', 'Platform'),
      status: 'pass',
      detail: `${Platform.OS} ${Platform.Version ?? ''}`
    })

    setChecks([...results])
    setDiagnosticStatus('done')
  }, [t])

  return { rootRef, diagnosticStatus, checks, hostEndpoints, runDiagnostics }
}
