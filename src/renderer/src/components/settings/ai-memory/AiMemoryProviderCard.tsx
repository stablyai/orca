import { Brain, CheckCircle2, XCircle } from 'lucide-react'
import type {
  AiMemoryProviderDescriptor,
  AiMemoryProviderId,
  AiMemoryStatus
} from '../../../../../shared/ai-memory/ai-memory-types'
import { useTranslate } from '@/i18n/use-translate'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { SettingsGroup } from '../section-layout/SettingsGroup'

export function AiMemoryProviderCard({
  providers,
  activeProviderId,
  status,
  onSelectProvider,
  onOpenViewer
}: {
  providers: AiMemoryProviderDescriptor[]
  activeProviderId: AiMemoryProviderId
  status: AiMemoryStatus
  onSelectProvider: (providerId: AiMemoryProviderId) => void
  onOpenViewer: () => void
}): React.JSX.Element {
  const t = useTranslate()

  return (
    <SettingsGroup
      id="ai-memory-provider"
      title={t('settings.aiMemory.providerTitle', 'Memory provider')}
      description={t(
        'settings.aiMemory.providerDesc',
        'Pluggable memory backend. Additional providers can be registered alongside AI Memory (Akita).'
      )}
      action={
        <Button type="button" size="sm" variant="outline" onClick={onOpenViewer}>
          <Brain className="mr-1.5 size-3.5" />
          {t('settings.aiMemory.openViewer', 'Open Memory Viewer')}
        </Button>
      }
    >
      <div className="divide-y divide-border">
        {providers.map((provider) => {
          const isActive = provider.id === activeProviderId
          return (
            <div
              key={provider.id}
              data-settings-row=""
              className="flex items-center justify-between gap-4 py-3.5"
            >
              <div className="min-w-0 space-y-1">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium text-foreground">{provider.name}</span>
                  {isActive ? (
                    <Badge variant="secondary">{t('settings.aiMemory.active', 'Active')}</Badge>
                  ) : null}
                  {isActive && status.version ? (
                    <span className="font-mono text-2xs text-muted-foreground">
                      {status.version}
                    </span>
                  ) : null}
                </div>
                <p className="text-2xs text-muted-foreground">{provider.description}</p>
              </div>
              {!isActive ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => onSelectProvider(provider.id)}
                >
                  {t('settings.aiMemory.select', 'Select')}
                </Button>
              ) : (
                <Badge variant="outline">
                  <span className="inline-flex items-center gap-1">
                    {status.running ? (
                      <CheckCircle2 className="size-3 text-workspace-status-review" />
                    ) : (
                      <XCircle className="size-3 text-muted-foreground" />
                    )}
                    {status.running
                      ? t('settings.aiMemory.connected', 'Connected')
                      : t('settings.aiMemory.offline', 'Offline')}
                  </span>
                </Badge>
              )}
            </div>
          )
        })}
      </div>
    </SettingsGroup>
  )
}
