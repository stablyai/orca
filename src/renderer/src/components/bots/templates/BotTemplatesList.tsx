import type { RefObject } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { BotTemplate } from '#shared/bots/create/bot-templates'
import type { BotTemplateGroup, BotTemplateMatch } from '#shared/bots/create/bot-template-view'
import { botTemplateCategoryLabel } from './bot-template-labels'
import { BotTemplateRow } from './BotTemplateRow'
import { CATEGORY_ICONS } from './BotTemplatesToolbar'

export function BotTemplatesList({
  listId,
  groups,
  results,
  selectedId,
  rows,
  onSelect,
  onUse
}: {
  listId: string
  groups: readonly BotTemplateGroup[]
  results: ReadonlyMap<string, BotTemplateMatch>
  selectedId: string | undefined
  /** Each shown row's element by template id, for the dialog's keys and scrolling. */
  rows: RefObject<Map<string, HTMLDivElement>>
  onSelect: (template: BotTemplate) => void
  onUse: (template: BotTemplate) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      id={listId}
      role="listbox"
      aria-label={t('bots.templates.title', 'Bot templates')}
      className="px-4 pb-5 @min-[36rem]:px-6"
    >
      {groups.map((group) => {
        const Icon = CATEGORY_ICONS[group.category]
        return (
          <section
            key={group.category}
            role="group"
            aria-label={botTemplateCategoryLabel(group.category, t)}
          >
            <h2 className="sticky top-0 z-[5] -mx-3 flex items-center gap-1.5 bg-popover px-3 py-2 text-xs font-medium text-muted-foreground">
              <Icon className="size-3 shrink-0" aria-hidden />
              {botTemplateCategoryLabel(group.category, t)}
            </h2>
            {group.templates.map((template) => (
              <BotTemplateRow
                key={template.id}
                id={`${listId}-${template.id}`}
                template={template}
                match={results.get(template.id)}
                current={template.id === selectedId}
                rowRef={(element) => {
                  if (element) {
                    rows.current.set(template.id, element)
                  } else {
                    rows.current.delete(template.id)
                  }
                }}
                onSelect={() => onSelect(template)}
                onUse={() => onUse(template)}
              />
            ))}
          </section>
        )
      })}
    </div>
  )
}
