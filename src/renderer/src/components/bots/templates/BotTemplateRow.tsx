import { ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import type { BotTemplate } from '../../../../../shared/bots/bot-templates'
import { botTemplateWord } from '../../../../../shared/bots/bot-template-text'
import { BotTemplateNeedsSetupBadge } from './BotTemplateDetail'
import { BotTemplateMascot } from './BotTemplateMascot'

export function BotTemplateRow({
  id,
  template,
  current,
  onSelect,
  onUse,
  rowRef
}: {
  id: string
  template: BotTemplate
  current: boolean
  onSelect: () => void
  onUse: () => void
  rowRef?: (element: HTMLDivElement | null) => void
}): React.JSX.Element {
  const t = useTranslate()
  const name = botTemplateWord(template, 'name', t)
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
