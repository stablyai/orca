import { useCallback, useEffect, useRef, useState } from 'react'
import { AlertCircle, CheckCircle2, LoaderCircle, RefreshCw } from 'lucide-react'
import {
  OPENSHELL_INSTALL_DOCS_URL,
  type OpenShellSetupStatus as SetupStatus
} from '#shared/remote-runtime/openshell/openshell-setup-status'
import { errorMessage } from '#shared/errors/error-message'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { Button } from '@/components/ui/button'
import { Label } from '../../../ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'

// Radix Select cannot hold an empty value, so the active gateway gets a sentinel.
const ACTIVE_GATEWAY = '__active__'

async function readSetupStatus(gateway: string): Promise<SetupStatus> {
  try {
    return await window.api.ephemeralVm.checkOpenShellSetup({ gateway })
  } catch (error) {
    return {
      cli: null,
      gateways: [],
      gateway: null,
      error: errorMessage(error)
    }
  }
}

type Props = {
  gateway: string
  onGatewayChange: (gateway: string) => void
}

/** Checks the CLI and gateway when shown, so enabling OpenShell says at once what is missing. */
export function OpenShellSetupStatus({ gateway, onGatewayChange }: Props): React.JSX.Element {
  const t = useTranslate()
  const [status, setStatus] = useState<SetupStatus | null>(null)
  const [checking, setChecking] = useState(false)
  // Only the latest check may write, so a slow check for an earlier gateway cannot land last.
  const latestCheck = useRef(0)

  const check = useCallback(async (): Promise<void> => {
    const request = ++latestCheck.current
    setChecking(true)
    const next = await readSetupStatus(gateway)
    if (request === latestCheck.current) {
      setStatus(next)
      setChecking(false)
    }
  }, [gateway])

  useEffect(() => {
    void check()
  }, [check])

  const active = status?.gateways.find((entry) => entry.active)
  const ok = (text: string): React.JSX.Element => (
    <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
      <CheckCircle2 className="size-3.5 shrink-0 text-status-success" />
      {text}
    </p>
  )
  const problem = (text: string): React.JSX.Element => (
    <p className="flex items-start gap-1.5 text-xs text-destructive">
      <AlertCircle className="mt-0.5 size-3.5 shrink-0" />
      <span>{text}</span>
    </p>
  )

  return (
    <div className="grid gap-3">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 space-y-1">
          {status === null ? (
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <LoaderCircle className="size-3.5 animate-spin" />
              {t('auto.components.settings.openShell.checking', 'Checking OpenShell…')}
            </p>
          ) : status.cli === null ? (
            problem(
              t(
                'auto.components.settings.openShell.cliMissing',
                'The openshell CLI was not found on PATH. Install OpenShell, then check again.'
              )
            )
          ) : (
            <>
              {ok(
                t('auto.components.settings.openShell.cliFound', 'OpenShell {{version}}', {
                  version: status.cli.version
                })
              )}
              {status.gateway?.connected
                ? ok(
                    t(
                      'auto.components.settings.openShell.gatewayConnected',
                      'Gateway {{name}} is connected',
                      { name: status.gateway.gateway }
                    )
                  )
                : problem(
                    t(
                      'auto.components.settings.openShell.gatewayDisconnected',
                      'The gateway is not connected: {{error}}',
                      { error: status.error ?? '' }
                    )
                  )}
            </>
          )}
        </div>
        <div className="flex shrink-0 gap-2">
          {status?.cli === null ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={(event) => openAppHttpLink(OPENSHELL_INSTALL_DOCS_URL, { event })}
            >
              {t('auto.components.settings.openShell.installGuide', 'Install guide')}
            </Button>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={checking}
            aria-label={t('auto.components.settings.openShell.checkAgain', 'Check again')}
            onClick={() => void check()}
          >
            <RefreshCw className={checking ? 'size-3.5 animate-spin' : 'size-3.5'} />
          </Button>
        </div>
      </div>
      {status?.cli && status.gateways.length > 0 ? (
        <div className="grid gap-1.5">
          <Label>{t('auto.components.settings.openShell.gatewayLabel', 'Gateway')}</Label>
          <Select
            value={gateway || ACTIVE_GATEWAY}
            onValueChange={(next) => onGatewayChange(next === ACTIVE_GATEWAY ? '' : next)}
          >
            <SelectTrigger size="sm" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ACTIVE_GATEWAY}>
                {t(
                  'auto.components.settings.openShell.activeGateway',
                  'Active gateway ({{name}})',
                  {
                    name: active?.name ?? '—'
                  }
                )}
              </SelectItem>
              {status.gateways.map((entry) => (
                <SelectItem key={entry.name} value={entry.name}>
                  {entry.name} · {entry.endpoint}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ) : null}
    </div>
  )
}
