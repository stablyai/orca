import React from 'react'
import { Loader2, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useSettingsHostLabel } from '../host-scope/use-host-setting'
import { GlobalRulesPane } from './GlobalRulesPane'
import { useGlobalRulesCapabilityStatus } from './use-global-rules-capability'

export function GlobalRulesSettings({
  target,
  onDirtyChange,
  discardSignal
}: {
  target: RuntimeClientTarget
  onDirtyChange?: (dirty: boolean) => void
  discardSignal?: number
}): React.JSX.Element {
  const t = useTranslate()
  const hostName = useSettingsHostLabel(target)
  const { status: support, retry } = useGlobalRulesCapabilityStatus(target)

  if (support === 'checking') {
    return (
      <div className="flex items-center gap-2 px-1 text-sm text-muted-foreground" role="status">
        <Loader2 className="size-4 animate-spin" />
        <span>{t('settings.globalRules.loading', 'Reading global rules…')}</span>
      </div>
    )
  }

  if (support === 'unreachable') {
    return (
      <div className="space-y-3 px-1" role="status">
        <p className="text-sm text-muted-foreground">
          {t(
            'settings.globalRules.unreachable',
            'Can’t reach {{host}}. Check that it’s online and connected, then try again.',
            { host: hostName }
          )}
        </p>
        <Button variant="outline" size="sm" onClick={retry}>
          <RefreshCw />
          {t('settings.globalRules.retry', 'Retry')}
        </Button>
      </div>
    )
  }

  if (support !== 'supported') {
    return (
      <div className="space-y-3 px-1" role="status">
        <p className="text-sm text-muted-foreground">
          {t('settings.globalRules.unsupported', 'Global rules aren’t available on {{host}} yet.', {
            host: hostName
          })}
        </p>
      </div>
    )
  }

  return (
    <GlobalRulesPane target={target} onDirtyChange={onDirtyChange} discardSignal={discardSignal} />
  )
}
