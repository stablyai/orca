import { ShieldAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '../../../../../shared/bot-types'

export function BotProviderBindingBanner({
  bot,
  onOpenSettings
}: {
  bot: Pick<Bot, 'hostId' | 'execution'>
  onOpenSettings?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const isInvalid = bot.execution?.authMode === 'provider_invalid'
  const invalidReason =
    bot.execution?.authMode === 'provider_invalid' ? bot.execution.reason : undefined

  return (
    <div
      className={
        isInvalid
          ? 'flex items-start justify-between gap-2.5 rounded-[10px] border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-foreground'
          : 'flex items-start justify-between gap-2.5 rounded-[10px] border border-border bg-secondary/40 px-3 py-2 text-xs text-muted-foreground'
      }
    >
      <div className="flex items-start gap-2">
        <ShieldAlert
          className={
            isInvalid
              ? 'mt-0.5 size-4 shrink-0 text-destructive'
              : 'mt-0.5 size-4 shrink-0 text-foreground'
          }
        />
        <span className="leading-4">
          {isInvalid
            ? invalidReason
              ? t(
                  'settings.bots.provider.invalidConfigNoticeWithReason',
                  'This bot’s provider configuration is invalid ({{reason}}) and cannot run until repaired. Select a valid provider or switch to host default authentication.',
                  { reason: invalidReason }
                )
              : t(
                  'settings.bots.provider.invalidConfigNotice',
                  'This bot’s provider configuration is invalid and cannot run until repaired. Select a valid provider or switch to host default authentication.'
                )
            : t(
                'settings.bots.provider.sharedBindingNotice',
                'Shared or imported bots never carry API keys. Bind a provider credential on this execution device ({{hostId}}) before running.',
                { hostId: bot.hostId }
              )}
        </span>
      </div>
      {onOpenSettings ? (
        <Button
          type="button"
          variant="outline"
          size="xs"
          className="shrink-0"
          onClick={onOpenSettings}
        >
          {isInvalid
            ? t('settings.bots.provider.repairConfigAction', 'Repair configuration')
            : t('settings.bots.provider.bindCredentialAction', 'Bind provider')}
        </Button>
      ) : null}
    </div>
  )
}
