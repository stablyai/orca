import { useState } from 'react'
import { Loader2, RefreshCw, ShieldCheck } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { runWithFinally } from '@/lib/run-with-finally'
import { appStoreActions } from '@/store/actions'
import type { Bf16StatusCopy } from './bf16-status-copy'

export function Bf16StatusRow({
  copy,
  configured,
  balanceError,
  canRefresh
}: {
  copy: Bf16StatusCopy
  configured: boolean
  balanceError: string | null
  canRefresh: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const [refreshing, setRefreshing] = useState(false)

  const handleRefreshBalance = async (): Promise<void> => {
    setRefreshing(true)
    await runWithFinally(
      () => appStoreActions.refreshBf16RateLimits(),
      () => setRefreshing(false)
    )
  }

  return (
    <div className="flex items-start gap-3 py-3">
      <ShieldCheck
        className={cn(
          'mt-0.5 size-4 shrink-0',
          configured ? 'text-foreground' : 'text-muted-foreground'
        )}
      />
      <div className="min-w-0 flex-1 space-y-0.5">
        {copy.title ? <p className="text-xs font-medium">{copy.title}</p> : null}
        {copy.help ? <p className="text-xs text-muted-foreground">{copy.help}</p> : null}
        {balanceError ? <p className="text-xs text-destructive">{balanceError}</p> : null}
      </div>
      {canRefresh ? (
        <Button
          variant="outline"
          size="xs"
          disabled={refreshing}
          onClick={() => void handleRefreshBalance()}
          className="shrink-0"
        >
          {refreshing ? (
            <Loader2 className="size-3 animate-spin" />
          ) : (
            <RefreshCw className="size-3" />
          )}
          {t('auto.components.settings.Bf16AccountsSection.refreshBalance', 'Refresh balance')}
        </Button>
      ) : null}
    </div>
  )
}
