import { useCallback, useEffect, useRef, useState } from 'react'
import { CircleAlert, Loader2, ShieldCheck } from 'lucide-react'
import { toast } from 'sonner'
import type { WindowsMobileFirewallStatus } from '#shared/remote-runtime/pairing/windows-mobile-firewall'
import { useMountedRef } from '../../hooks/useMountedRef'
import { useTranslate } from '../../i18n/use-translate'
import { Button } from '../ui/button'
import { cn } from '../../lib/class-names'
import {
  isWindowsFirewallRepairVerified,
  windowsFirewallProblem,
  windowsFirewallProblemCopy
} from './windows-firewall-problem'

type WindowsFirewallNoticeProps = {
  pairingReady: boolean
  address?: string
  /** Relay offers still carry a LAN endpoint, but a blocked one is not fatal. */
  usingRelay?: boolean
  className?: string
}

export function WindowsFirewallNotice({
  pairingReady,
  address,
  usingRelay = false,
  className
}: WindowsFirewallNoticeProps): React.JSX.Element | null {
  const t = useTranslate()
  const [status, setStatus] = useState<WindowsMobileFirewallStatus | null>(null)
  const [repairing, setRepairing] = useState(false)
  const mountedRef = useMountedRef()
  const inspectIdRef = useRef(0)

  const inspect = useCallback(async (): Promise<WindowsMobileFirewallStatus | null> => {
    // UAC focus changes can race post-repair inspection; publish only the latest result.
    const inspectId = ++inspectIdRef.current
    if (!pairingReady) {
      setStatus(null)
      return null
    }
    try {
      const next = await window.api.mobile.getWindowsFirewallStatus(
        address ? { address } : undefined
      )
      if (mountedRef.current && inspectIdRef.current === inspectId) {
        setStatus(next)
      }
      return next
    } catch {
      if (mountedRef.current && inspectIdRef.current === inspectId) {
        setStatus(null)
      }
      return null
    }
  }, [address, mountedRef, pairingReady])

  useEffect(() => {
    void inspect()
    window.addEventListener('focus', inspect)
    return () => window.removeEventListener('focus', inspect)
  }, [inspect])

  if (!pairingReady || !status?.supported) {
    return null
  }
  const firewallStatus = status
  const problem = windowsFirewallProblem(firewallStatus)
  if (!problem) {
    return null
  }
  const { title, description } = windowsFirewallProblemCopy(problem, firewallStatus.port, t)

  async function repair(): Promise<void> {
    setRepairing(true)
    try {
      const result = await window.api.mobile.repairWindowsFirewall()
      if (!mountedRef.current) {
        return
      }
      if (result.ok) {
        // Successful elevation proves execution, not that managed policy removed overriding Block rules.
        const next = await inspect()
        if (!mountedRef.current) {
          return
        }
        if (next?.supported && isWindowsFirewallRepairVerified(next)) {
          toast.success(
            t(
              'auto.components.mobile.WindowsFirewallNotice.repair-success',
              'Windows Firewall now allows Orca Mobile on private networks'
            )
          )
          return
        }
        if (!next) {
          setStatus(firewallStatus)
        }
        toast.error(
          t(
            'auto.components.mobile.WindowsFirewallNotice.repair-unverified',
            'Windows Firewall access could not be verified'
          )
        )
        return
      }
      if (result.reason !== 'cancelled') {
        toast.error(
          t(
            'auto.components.mobile.WindowsFirewallNotice.repair-failed',
            'Could not update the Windows Firewall rules'
          )
        )
      }
    } catch {
      if (mountedRef.current) {
        toast.error(
          t(
            'auto.components.mobile.WindowsFirewallNotice.repair-failed',
            'Could not update the Windows Firewall rules'
          )
        )
      }
    } finally {
      if (mountedRef.current) {
        setRepairing(false)
      }
    }
  }

  return (
    <div className={cn('rounded-lg border border-border bg-muted/40 p-3', className)}>
      <div className="flex items-start gap-2.5">
        <CircleAlert className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1 space-y-2">
          <div className="space-y-1">
            <p className="text-sm font-medium">{title}</p>
            <p className="text-xs text-muted-foreground">{description}</p>
            {usingRelay ? (
              <p className="text-xs text-muted-foreground">
                {t(
                  'auto.components.mobile.WindowsFirewallNotice.relay-note',
                  'Pairing still works over Orca Relay — allowing this only adds the faster local connection.'
                )}
              </p>
            ) : null}
          </div>
          {problem === 'public-network' ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void window.api.mobile.openWindowsNetworkSettings()}
            >
              {t(
                'auto.components.mobile.WindowsFirewallNotice.open-settings',
                'Open network settings'
              )}
            </Button>
          ) : (
            <Button type="button" size="sm" onClick={() => void repair()} disabled={repairing}>
              {repairing ? (
                <Loader2 className="animate-spin" />
              ) : (
                <ShieldCheck aria-hidden="true" />
              )}
              {repairing
                ? t('auto.components.mobile.WindowsFirewallNotice.waiting', 'Waiting for Windows…')
                : problem === 'blocking-rule'
                  ? t(
                      'auto.components.mobile.WindowsFirewallNotice.repair',
                      'Repair firewall access'
                    )
                  : t(
                      'auto.components.mobile.WindowsFirewallNotice.allow',
                      'Allow phone connections'
                    )}
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}
