import { ServerCog } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useAppStore } from '@/store/index'
import type { ProviderHostScope } from './provider-account-scope'
import { useTranslate } from '@/i18n/use-translate'

type ProviderHostScopeControlProps = {
  labelPrefix: string
  scope: ProviderHostScope
  className?: string
  /** The Settings Host menu changes this scope, so no link to the default host is offered. */
  followsHostPicker?: boolean
}

export function ProviderHostScopeControl({
  labelPrefix,
  scope,
  className,
  followsHostPicker
}: ProviderHostScopeControlProps): React.JSX.Element {
  const t = useTranslate()
  const openSettingsPage = useAppStore((state) => state.openSettingsPage)
  const openSettingsTarget = useAppStore((state) => state.openSettingsTarget)

  const openHostsSettings = (): void => {
    openSettingsPage()
    openSettingsTarget({ pane: 'servers', repoId: null, sectionId: 'default-runtime' })
  }

  return (
    <div className={className}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        {/* Wrap actions before narrow integration cards collapse the scope copy. */}
        <div className="min-w-[min(14rem,100%)] flex-1">
          <span className="font-medium text-foreground">
            {t(
              'auto.components.settings.ProviderHostScopeControl.scope_label',
              '{{value0}}: {{value1}}',
              { value0: labelPrefix, value1: scope.label }
            )}
          </span>
          <div className="mt-0.5 text-muted-foreground">{scope.description}</div>
        </div>
        {followsHostPicker ? null : (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="shrink-0"
            onClick={openHostsSettings}
          >
            <ServerCog className="size-3.5" />
            {t(
              'auto.components.settings.ProviderHostScopeControl.change_host',
              'Open Remote Servers'
            )}
          </Button>
        )}
      </div>
    </div>
  )
}
