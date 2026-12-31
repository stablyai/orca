import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { HostInstance } from 'react-native'
import { Platform } from 'react-native'
import type { Translate } from '../i18n/mobile-i18n'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { shownNow, useShown, useSignInKey } from '../account/computers/use-account-computers'
import type { HostCatalogEntry, HostProfile } from '../host-catalog/host-profile'
import { loadHostCatalog } from '../host-catalog/host-store'
import { useRpcClientContext } from '../transport/connection/client-context'
import { checkComputer, type CheckOutcome } from './computer-check'
import { startDiagnosticFetchTimeout } from './diagnostic-fetch-timeout'
import type { CheckResult, DiagnosticStatus } from './troubleshoot-view'

export function useTroubleshootDiagnostics() {
  const t = useMobileTranslation()
  const clients = useRpcClientContext()
  const [diagnosticStatus, setDiagnosticStatus] = useState<DiagnosticStatus>('idle')
  const [checks, setChecks] = useState<CheckResult[]>([])
  const [stored, setStored] = useState<HostCatalogEntry[] | null>(null)
  const shown = useShown(stored)
  const hostEndpoints = useMemo(() => shown?.map((host) => host.endpoint) ?? [], [shown])
  const signInKey = useSignInKey()
  const runRef = useRef<AbortController | null>(null)

  useEffect(() => {
    let disposed = false
    const initialRun = runRef.current
    void loadHostCatalog().then(
      (hosts) => {
        if (!disposed && runRef.current === initialRun) {
          setStored(hosts)
        }
      },
      () => {
        // Keep default advice when the saved host catalog cannot be read.
      }
    )
    return () => {
      disposed = true
    }
  }, [signInKey])

  const rootRef = useCallback((node: HostInstance | null): void => {
    if (node === null) {
      // A run can outlive the screen.
      runRef.current?.abort()
    }
  }, [])

  const runDiagnostics = useCallback(async () => {
    runRef.current?.abort()
    const run = new AbortController()
    runRef.current = run
    const { signal } = run
    const settle = (id: string, outcome: CheckOutcome) => {
      if (!signal.aborted) {
        setChecks((rows) =>
          rows.map((row) => (row.id === id ? { id, label: row.label, ...outcome } : row))
        )
      }
    }
    let computers = pairedComputers(shown ?? [])
    setDiagnosticStatus('running')
    setChecks((before) => pendingChecks(computers, before, t))
    try {
      const read = await loadHostCatalog()
      if (signal.aborted) {
        return
      }
      setStored(read)
      computers = pairedComputers(shownNow(read))
      setChecks((before) => pendingChecks(computers, before, t))
      settle(PAIRED_CHECK, describePaired(computers.length, t))
    } catch {
      settle(PAIRED_CHECK, {
        status: 'warn',
        detail: t(
          'diagnostics.useTroubleshootDiagnostics.hostDataFailed',
          'Could not read your computers’ data'
        )
      })
    }
    if (signal.aborted) {
      return
    }
    const computersChecked = Promise.all(
      computers.map(async (computer) => {
        const outcome = await checkComputer(clients, computer, signal, t).catch(
          (): CheckOutcome => ({
            status: 'warn',
            detail: t('diagnostics.useTroubleshootDiagnostics.hostTestFailed', 'Could not test')
          })
        )
        settle(computer.id, outcome)
        return outcome.overInternet === true
      })
    )
    const internetChecked = checkInternet(signal, t).then(async (outcome) => {
      // The address it asks is blocked in some countries; a computer that answers over the internet settles it.
      const works = outcome.status !== 'pass' && (await computersChecked).includes(true)
      settle(INTERNET_CHECK, works ? internetWorks(t) : outcome)
    })
    await Promise.all([computersChecked, internetChecked])
    if (!signal.aborted) {
      setDiagnosticStatus('done')
    }
  }, [clients, shown, t])

  return { rootRef, diagnosticStatus, checks, hostEndpoints, runDiagnostics }
}

const PAIRED_CHECK = 'paired'
const INTERNET_CHECK = 'internet'

function pairedComputers(catalog: readonly HostCatalogEntry[]): HostProfile[] {
  return catalog.flatMap(({ profile }) => profile ?? [])
}

/** Every row at once. One checked before keeps its words until the new answer, so the page holds still. */
function pendingChecks(
  computers: readonly HostProfile[],
  before: readonly CheckResult[],
  t: Translate
): CheckResult[] {
  const pending = (id: string, label: string): CheckResult => {
    const last = before.find((row) => row.id === id)
    return {
      id,
      label,
      status: 'pending',
      detail: last?.detail ?? t('settings.appUpdateSettingsRows.checking', 'Checking…'),
      nextStep: last?.nextStep
    }
  }
  return [
    pending(
      PAIRED_CHECK,
      t('diagnostics.useTroubleshootDiagnostics.pairedHosts', 'Paired computers')
    ),
    pending(INTERNET_CHECK, t('diagnostics.useTroubleshootDiagnostics.internet', 'Internet')),
    {
      id: 'platform',
      label: t('diagnostics.useTroubleshootDiagnostics.platform', 'Platform'),
      status: 'pass',
      detail: `${Platform.OS} ${Platform.Version ?? ''}`
    },
    ...computers.map(({ id, name }) => pending(id, name))
  ]
}

function describePaired(count: number, t: Translate): CheckOutcome {
  return count > 0
    ? {
        status: 'pass',
        detail: t('diagnostics.useTroubleshootDiagnostics.pairedCount', '{{count}} paired', {
          count
        })
      }
    : {
        status: 'fail',
        detail: t(
          'diagnostics.useTroubleshootDiagnostics.noPairedHosts',
          'None — scan a QR to pair'
        )
      }
}

const internetWorks = (t: Translate): CheckOutcome => ({
  status: 'pass',
  detail: t('diagnostics.useTroubleshootDiagnostics.connected', 'Connected')
})

async function checkInternet(signal: AbortSignal, t: Translate): Promise<CheckOutcome> {
  const timeout = startDiagnosticFetchTimeout(5000)
  signal.addEventListener('abort', timeout.dispose)
  try {
    const { ok } = await fetch('https://dns.google/resolve?name=example.com&type=A', {
      signal: timeout.signal
    })
    return ok
      ? internetWorks(t)
      : {
          status: 'warn',
          detail: t(
            'diagnostics.useTroubleshootDiagnostics.unexpectedResponse',
            'Unexpected response'
          )
        }
  } catch {
    return {
      status: 'fail',
      detail: t('diagnostics.useTroubleshootDiagnostics.noConnection', 'No connection')
    }
  } finally {
    signal.removeEventListener('abort', timeout.dispose)
    timeout.dispose()
  }
}
