import { AlertTriangle, Loader2, RefreshCw } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { SecuritySurface } from '@/components/ui/security-surface'
import { useTranslate } from '@/i18n/use-translate'

export function ManagedSignInGateStatusError({
  contained,
  error,
  retrying,
  onRetry
}: {
  contained: boolean
  error: string
  retrying: boolean
  onRetry: () => void
}): React.JSX.Element {
  const t = useTranslate()

  return (
    <SecuritySurface>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="managed-signin-gate-error-title"
        data-testid="managed-signin-gate-error"
        className={`${contained ? 'absolute' : 'fixed'} inset-0 z-[120] flex flex-col bg-background text-foreground`}
      >
        {/* Keep the top titlebar draggable and clear of macOS traffic lights / window controls. */}
        <div className="h-[var(--app-header-height,36px)] w-full shrink-0 [-webkit-app-region:drag]" />
        <div className="flex flex-1 items-center justify-center p-6">
          <div className="w-full max-w-md space-y-5 rounded-xl border border-border bg-card p-6 text-card-foreground shadow-xs">
            <div className="flex items-center justify-between gap-3">
              <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                <AlertTriangle className="size-5 text-destructive" />
              </div>
              <Badge variant="outline">
                {t('auto.components.ManagedSignInGate.managedBadge', 'Organization managed')}
              </Badge>
            </div>

            <div className="space-y-1.5">
              <h1 id="managed-signin-gate-error-title" className="text-base font-semibold">
                {t(
                  'auto.components.ManagedSignInGate.statusErrorTitle',
                  'Unable to verify organization access'
                )}
              </h1>
              <p className="text-sm leading-5 text-muted-foreground">
                {t(
                  'auto.components.ManagedSignInGate.statusErrorDescription',
                  'Quibo could not check your organization sign-in status. Try again to continue.'
                )}
              </p>
            </div>

            <div
              role="alert"
              className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs leading-5 text-destructive wrap-anywhere"
            >
              {error}
            </div>

            <div className="pt-1">
              <Button
                type="button"
                disabled={retrying}
                data-testid="managed-signin-gate-retry"
                onClick={onRetry}
              >
                {retrying ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <RefreshCw className="size-4" />
                )}
                {t('auto.components.ManagedSignInGate.retryStatusCheck', 'Retry')}
              </Button>
            </div>
          </div>
        </div>
      </div>
    </SecuritySurface>
  )
}
