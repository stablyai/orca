import { ChevronRight, Clock, Plug } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import {
  BOT_CONNECTOR_NAMES,
  type BotTemplate
} from '../../../../../shared/bots/create/bot-templates'
import {
  botTemplateScheduleWords,
  botTemplateWord
} from '../../../../../shared/bots/create/bot-template-text'
import type { BotTemplateMatch } from '../../../../../shared/bots/create/bot-template-view'
import { BotAppBrandLogo, hasBotAppBrand } from '../apps/BotAppBrandLogo'
import { BotTemplateNeedsSetupBadge } from './BotTemplateDetail'
import { BotTemplateMascot } from './BotTemplateMascot'

export function BotTemplateRow({
  id,
  template,
  match,
  current,
  onSelect,
  onUse,
  rowRef
}: {
  id: string
  template: BotTemplate
  match?: BotTemplateMatch
  current: boolean
  onSelect: () => void
  onUse: () => void
  rowRef?: (element: HTMLDivElement | null) => void
}): React.JSX.Element {
  const t = useTranslate()
  const name = botTemplateWord(template, 'name', t)
  const schedule = match?.schedule && botTemplateScheduleWords(template, match.schedule, t)
  return (
    <div
      id={id}
      ref={rowRef}
      role="option"
      aria-selected={current}
      data-current={current}
      tabIndex={current ? 0 : -1}
      onClick={onSelect}
      onDoubleClick={onUse}
      className={cn(
        'group -mx-2 flex cursor-pointer items-center gap-3 rounded-md px-2 py-2.5 outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring',
        current && 'bg-accent hover:bg-accent'
      )}
    >
      <BotTemplateMascot template={template} className="size-8 shrink-0 rounded-lg" />
      <div className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-sm font-medium [overflow-wrap:anywhere]">{name}</span>
          {template.needsSetup ? <BotTemplateNeedsSetupBadge /> : null}
        </span>
        <p className="text-xs leading-5 text-muted-foreground [overflow-wrap:anywhere]">
          {botTemplateWord(template, 'line', t)}
        </p>
        {schedule ? (
          <p className="mt-1.5 flex items-start gap-1.5 text-xs wrap-anywhere">
            <Clock aria-hidden className="mt-0.5 size-3 shrink-0" />
            <span>
              {schedule.when} · {schedule.what}
            </span>
          </p>
        ) : null}
        {match?.showConnectors ? (
          <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-xs">
            {template.connectors.map((kind) => (
              <span key={kind} className="inline-flex items-center gap-1.5">
                {hasBotAppBrand(kind) ? (
                  <BotAppBrandLogo app={{ id: kind }} size="xs" />
                ) : (
                  <Plug aria-hidden className="size-3.5" />
                )}
                {BOT_CONNECTOR_NAMES[kind]}
              </span>
            ))}
          </div>
        ) : null}
      </div>
      <ChevronRight
        aria-hidden
        className="size-4 shrink-0 text-muted-foreground @min-[56rem]:hidden"
      />
      <Button
        type="button"
        variant="outline"
        size="xs"
        tabIndex={-1}
        aria-label={t('bots.templates.useNamed', 'Use {{name}}', { name })}
        className={cn('@max-[56rem]:hidden', !current && 'invisible group-hover:visible')}
        onClick={(event) => {
          event.stopPropagation()
          onUse()
        }}
      >
        {t('bots.templates.use', 'Use')}
      </Button>
    </div>
  )
}
