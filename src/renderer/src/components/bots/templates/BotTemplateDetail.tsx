import { BadgeCheck } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { BotTemplate } from '../../../../../shared/bots/bot-templates'
import { botTemplateWord } from '../../../../../shared/bots/bot-template-text'
import { BotTemplateComesWith, BotTemplateComesWithHeading } from './BotTemplateComesWith'
import { BotTemplateMascot } from './BotTemplateMascot'
import { botTemplateCategoryLabel } from './bot-template-labels'

const SECTION_TITLE = 'mb-1.5 text-xs font-medium text-muted-foreground'

export function BotTemplateNeedsSetupBadge(): React.JSX.Element {
  const t = useTranslate()
  return <Badge variant="referenceLabel">{t('bots.templates.needsSetup', 'Needs setup')}</Badge>
}

export function BotTemplateDetail({
  template,
  onUse
}: {
  template: BotTemplate
  onUse: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const name = botTemplateWord(template, 'name', t)
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        role="region"
        aria-label={t('bots.templates.aboutTemplate', 'About {{name}}', { name })}
        className="min-h-0 flex-1 space-y-5 overflow-y-auto p-4 scrollbar-sleek [overflow-wrap:anywhere] @min-[36rem]:p-6"
      >
        <div className="flex items-center gap-3">
          <BotTemplateMascot template={template} className="size-14 shrink-0 rounded-xl" />
          <div className="min-w-0">
            <h2 className="flex flex-wrap items-center gap-x-2 gap-y-1 text-lg font-semibold text-foreground">
              <span>{name}</span>
              {template.needsSetup ? <BotTemplateNeedsSetupBadge /> : null}
            </h2>
            <p className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
              <span>{botTemplateCategoryLabel(template.category, t)}</span>
              <span className="inline-flex items-center gap-1">
                <span aria-hidden="true">·</span>
                {t('bots.templates.publisher', 'by Orca')}
                <BadgeCheck
                  className="size-3.5 shrink-0 text-callout-note"
                  role="img"
                  aria-label={t('bots.templates.official', 'Official Orca template')}
                />
              </span>
            </p>
          </div>
        </div>
        <p className="text-sm text-foreground">{botTemplateWord(template, 'line', t)}</p>
        <div className="rounded-lg border border-border bg-muted/40 p-3">
          <p className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
            <BotTemplateMascot template={template} className="size-4 rounded" />
            <span className="font-medium text-foreground">{name}</span>
            {t('bots.templates.inItsChat', 'in its chat')}
          </p>
          {(['example1', 'example2'] as const).map((field) => (
            <p key={field} className="mt-1.5 text-sm text-foreground">
              {botTemplateWord(template, field, t)}
            </p>
          ))}
        </div>
        <section>
          <h3 className={SECTION_TITLE}>{t('bots.templates.firstChat', 'What it does first')}</h3>
          <p className="text-sm text-foreground">{botTemplateWord(template, 'firstChat', t)}</p>
        </section>
        {template.needsSetup ? (
          <section className="rounded-md border border-border bg-muted/40 p-3">
            <h3 className={SECTION_TITLE}>{t('bots.templates.needsSetup', 'Needs setup')}</h3>
            <p className="text-sm text-foreground">{botTemplateWord(template, 'needsSetup', t)}</p>
          </section>
        ) : null}
        <section>
          <BotTemplateComesWithHeading />
          <BotTemplateComesWith template={template} />
        </section>
      </div>
      <div className="shrink-0 border-t border-border px-4 py-3 @min-[36rem]:px-6">
        <Button type="button" className="w-full" onClick={onUse}>
          {t('bots.templates.useTemplate', 'Use template…')}
        </Button>
      </div>
    </div>
  )
}
