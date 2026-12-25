import { useRef, useState } from 'react'
import { Activity } from 'lucide-react'
import { DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import type {
  CodexConnectionCheck as Check,
  CodexConnectionDiagnostics
} from '#shared/agent-accounts/codex/codex-connection-diagnostics'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { runWithFinally } from '@/lib/run-with-finally'
import type { AccountOwner } from '@/runtime/provider-accounts/ownership/wsl-host-account-owner'
import type { RateLimitRuntimeTarget } from '#shared/agent-usage/rate-limits/rate-limit-types'

function checkLabel(check: Check, t: Translate): string {
  switch (check) {
    case 'passed':
      return t('codexConnection.passed', 'Passed')
    case 'warning':
      return t('codexConnection.warning', 'Warning')
    case 'failed':
      return t('codexConnection.failed', 'Failed')
    case 'not-checked':
      return t('codexConnection.notChecked', 'Could not verify')
  }
}

export function CodexConnectionCheck({
  owner,
  usageRuntime
}: {
  owner: AccountOwner
  usageRuntime: RateLimitRuntimeTarget
}): React.JSX.Element {
  const wsl =
    owner.wslHostDistro !== null
      ? { distro: owner.wslHostDistro }
      : usageRuntime.runtime === 'wsl'
        ? { distro: usageRuntime.wslDistro }
        : undefined
  return (
    <CheckForRuntime
      key={wsl ? `wsl:${wsl.distro ?? ''}` : 'native'}
      target={owner.target}
      wsl={wsl}
    />
  )
}

function CheckForRuntime({
  target,
  wsl
}: {
  target: RuntimeClientTarget
  wsl?: { distro: string | null }
}): React.JSX.Element {
  const t = useTranslate()
  const inFlight = useRef(false)
  const [pending, setPending] = useState(false)
  const [result, setResult] = useState<
    CodexConnectionDiagnostics | 'unavailable' | 'old-host' | null
  >(null)

  const check = (): void => {
    if (inFlight.current) {
      return
    }
    inFlight.current = true
    setPending(true)
    setResult(null)
    void runWithFinally(
      () =>
        callRuntimeRpc(target, 'preflight.diagnoseCodexConnection', wsl ? { wsl } : {}, {
          timeoutMs: 25_000,
          wake: false
        }).then(
          (value) => setResult(value ?? 'unavailable'),
          (error: unknown) =>
            setResult(
              error instanceof RuntimeRpcCallError && error.code === 'method_not_found'
                ? 'old-host'
                : 'unavailable'
            )
        ),
      () => {
        inFlight.current = false
        setPending(false)
      }
    )
  }

  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuItem
        aria-disabled={pending}
        onSelect={(event) => {
          event.preventDefault()
          check()
        }}
      >
        {pending ? <LoadingSpinner /> : <Activity />}
        {t('codexConnection.check', 'Check Codex connection')}
      </DropdownMenuItem>
      <div role="status" className="px-2 text-xs text-muted-foreground">
        {pending ? (
          <p className="py-1">{t('codexConnection.checking', 'Checking connection…')}</p>
        ) : result === 'old-host' ? (
          <p className="py-1">
            {t(
              'codexConnection.oldHost',
              'This Orca host does not support connection diagnostics yet.'
            )}
          </p>
        ) : result === 'unavailable' ? (
          <p className="py-1">
            {t(
              'codexConnection.unavailable',
              'Could not run Codex connection diagnostics on this host.'
            )}
          </p>
        ) : result ? (
          <dl className="space-y-1 py-1">
            <div className="flex justify-between gap-2">
              <dt>{t('codexConnection.http', 'Provider HTTP')}</dt>
              <dd>{checkLabel(result.http, t)}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt>{t('codexConnection.websocket', 'WebSocket')}</dt>
              <dd>{checkLabel(result.websocket, t)}</dd>
            </div>
          </dl>
        ) : null}
      </div>
    </>
  )
}
