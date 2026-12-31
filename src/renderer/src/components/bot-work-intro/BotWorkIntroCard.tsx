import { ArrowRight, MessageCircleQuestion, Network, Sparkles } from 'lucide-react'
import { CarriedBotAvatar } from '@/components/bots/avatars/BotAvatar'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { NoticeCloseButton } from '@/components/ui/notice-close-button'
import { SwitchIndicator } from '@/components/ui/switch'
import { useTranslate } from '@/i18n/use-translate'
import { mascotAvatar } from '#shared/bot-avatar'
import { BOT_WORK_CHOICE_NAMES } from '#shared/bots/settings/bot-work-choices'

const HEADING_ID = 'bot-work-intro-heading'

/** The two switches as they look in Bots settings; a click goes there, as they look usable. */
function SettingsPicture({ onClick }: { onClick: () => void }): React.JSX.Element {
  const t = useTranslate()
  const rows = [
    { icon: Network, label: t('settings.bots.useWorkers', BOT_WORK_CHOICE_NAMES.codeWork) },
    {
      icon: MessageCircleQuestion,
      label: t('settings.bots.trackTasks', BOT_WORK_CHOICE_NAMES.questions)
    }
  ]
  return (
    <div
      aria-hidden="true"
      onClick={onClick}
      className="cursor-pointer overflow-hidden rounded-t-xl border-b border-(--notice-border) bg-[color-mix(in_srgb,var(--unread)_18%,var(--notice-surface))] px-6 pt-5"
    >
      <div className="rounded-t-[10px] border border-b-0 border-(--notice-border) bg-(--notice-surface) px-3.5 pt-2.5 pb-1.5 shadow-floating">
        <div className="flex items-center gap-2.5 pb-2 text-sm font-semibold">
          <CarriedBotAvatar name="" avatar={mascotAvatar('A1')} className="size-9 rounded-lg" />
          {t('bots.section.title', 'Bots')}
        </div>
        {rows.map((row) => (
          <div
            key={row.label}
            className="flex min-h-9 items-center gap-2.5 border-t border-(--notice-border) text-xs"
          >
            <row.icon className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate">{row.label}</span>
            <SwitchIndicator checked size="compact" />
          </div>
        ))}
      </div>
    </div>
  )
}

/** Tells who already used worker agents or Needs you that both are now theirs to change. */
export function BotWorkIntroCard({
  onOpenSettings,
  onDismiss
}: {
  onOpenSettings: () => void
  onDismiss: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      data-paints-over-native-views=""
      className="animate-in fade-in-0 motion-safe:slide-in-from-bottom-3"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation()
          onDismiss()
        }
      }}
    >
      <Card
        size="notice"
        role="complementary"
        aria-labelledby={HEADING_ID}
        className="relative overflow-visible"
      >
        <NoticeCloseButton
          label={t('featureTips.chatUiHere.dismiss', 'Dismiss')}
          onClick={onDismiss}
        />
        <SettingsPicture onClick={onOpenSettings} />
        <div className="px-[18px] pt-4 pb-4">
          <div className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-unread">
            <Sparkles className="size-3.5 shrink-0" aria-hidden="true" />
            {t('bots.workIntro.eyebrow', 'New in Bots')}
          </div>
          <h2 id={HEADING_ID} className="text-[16px] leading-snug font-semibold tracking-[-0.02em]">
            {t('bots.workIntro.title', 'Bots’ worker agents are now optional')}
          </h2>
          <p className="mt-1.5 text-[13px] leading-relaxed text-(--notice-description)">
            {t(
              'bots.workIntro.body',
              'Your bots can do the code work themselves. Task tracking is optional too.'
            )}
          </p>
          <div className="mt-4 flex justify-end">
            <Button size="sm-notice" onClick={onOpenSettings}>
              {t('bots.workIntro.openSettings', 'Open settings')}
              <ArrowRight className="size-3.5" aria-hidden="true" />
            </Button>
          </div>
        </div>
      </Card>
    </div>
  )
}
