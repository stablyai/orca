import { Check } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  SettingsInsetGroup,
  SettingsInsetRow
} from '@/components/bots/settings-view/BotSettingsRows'
import { useTranslate } from '@/i18n/use-translate'

export function BotProviderAuthModeGroup({
  supportsClaudeProvider,
  hasIncompatibleBinding,
  isProviderMode,
  busy,
  onSelectHostDefault,
  onSelectIndependentProvider
}: {
  supportsClaudeProvider: boolean
  hasIncompatibleBinding: boolean
  isProviderMode: boolean
  busy: boolean
  onSelectHostDefault: () => void
  onSelectIndependentProvider: () => void
}): React.JSX.Element {
  const t = useTranslate()

  if (!supportsClaudeProvider) {
    return (
      <SettingsInsetGroup title={t('settings.bots.provider.title', 'Authentication & Provider')}>
        <SettingsInsetRow
          title={t('settings.bots.provider.hostDefault', 'Host default authentication')}
          detail={
            hasIncompatibleBinding
              ? t(
                  'settings.bots.provider.incompatibleBindingNotice',
                  'This bot still has an independent provider binding that is incompatible with its current agent. Switch back to Claude or explicitly clear the provider binding.'
                )
              : t(
                  'settings.bots.provider.adapterUnsupported',
                  'Independent API providers are currently available for Claude bots.'
                )
          }
          wrapDetail
          end={
            hasIncompatibleBinding ? (
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={busy}
                onClick={onSelectHostDefault}
              >
                {t('settings.bots.provider.unbindProvider', 'Use host default')}
              </Button>
            ) : null
          }
        />
      </SettingsInsetGroup>
    )
  }

  return (
    <SettingsInsetGroup
      title={t('settings.bots.provider.title', 'Authentication & Provider')}
      foot={t(
        'settings.bots.provider.isolationFoot',
        'Independent provider mode strips host subscription auth and uses only the bound API key and endpoint. Incomplete configuration fails instead of falling back.'
      )}
    >
      <button
        type="button"
        role="radio"
        aria-checked={!isProviderMode}
        disabled={busy}
        onClick={onSelectHostDefault}
        className="block w-full text-left outline-none transition-colors hover:bg-accent/60 focus-visible:bg-accent/60"
      >
        <SettingsInsetRow
          title={t('settings.bots.provider.hostDefault', 'Host default authentication')}
          detail={t(
            'settings.bots.provider.hostDefaultDescription',
            'Use this device’s default Claude login and account selection.'
          )}
          wrapDetail
          end={!isProviderMode ? <Check aria-hidden className="size-4 text-foreground" /> : null}
        />
      </button>
      <button
        type="button"
        role="radio"
        aria-checked={isProviderMode}
        disabled={busy}
        onClick={onSelectIndependentProvider}
        className="block w-full text-left outline-none transition-colors hover:bg-accent/60 focus-visible:bg-accent/60"
      >
        <SettingsInsetRow
          title={t('settings.bots.provider.independent', 'Independent API Provider')}
          detail={t(
            'settings.bots.provider.independentDescription',
            'Bind a dedicated Claude API key, endpoint, and model isolated from host sessions.'
          )}
          wrapDetail
          end={isProviderMode ? <Check aria-hidden className="size-4 text-foreground" /> : null}
        />
      </button>
    </SettingsInsetGroup>
  )
}
