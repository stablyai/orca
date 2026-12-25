import type { RefObject } from 'react'
import {
  CodeXml,
  FileText,
  LayoutGrid,
  Megaphone,
  MessagesSquare,
  Rocket,
  Search,
  UserRoundCheck,
  Wrench,
  X
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import {
  BOT_TEMPLATE_CATEGORIES,
  type BotTemplateCategory
} from '../../../../../shared/bots/create/bot-templates'
import { botTemplateCategoryLabel } from './bot-template-labels'

export const CATEGORY_ICONS = {
  coding: CodeXml,
  releases: Rocket,
  support: MessagesSquare,
  planning: FileText,
  content: Megaphone,
  ops: Wrench,
  personal: UserRoundCheck
}

export function BotTemplatesToolbar({
  searchRef,
  listId,
  selectedId,
  query,
  category,
  updateFilter,
  clearSearch
}: {
  searchRef: RefObject<HTMLInputElement | null>
  listId: string
  selectedId?: string
  query: string
  category: BotTemplateCategory | null
  updateFilter: (query: string, category: BotTemplateCategory | null) => void
  clearSearch: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const label = (category: BotTemplateCategory) => botTemplateCategoryLabel(category, t)
  const categoryLabel = category ? label(category) : t('bots.templates.allCategories', 'All')
  const filterLabel = t('bots.templates.filterCategory', 'Filter by category')
  const CategoryIcon = category ? CATEGORY_ICONS[category] : LayoutGrid
  return (
    <div className="@container/bot-toolbar flex shrink-0 items-center gap-2 px-4 pt-4 pb-2 @min-[36rem]:px-6">
      <div className="relative min-w-0 flex-1">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          ref={searchRef}
          value={query}
          onChange={(event) => updateFilter(event.target.value, category)}
          placeholder={t('bots.templates.search', 'Search templates')}
          aria-label={t('bots.templates.search', 'Search templates')}
          role="combobox"
          aria-expanded={!!selectedId}
          aria-autocomplete="list"
          aria-controls={selectedId ? listId : undefined}
          aria-activedescendant={selectedId ? `${listId}-${selectedId}` : undefined}
          inset="leadingIcon"
          variant="sidebarSearch"
          adornment="trailing"
        />
        {query ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost-muted"
                size="icon-xs"
                aria-label={t('bots.templates.clearSearch', 'Clear search')}
                onClick={clearSearch}
                className="absolute top-1/2 right-1.5 -translate-y-1/2"
              >
                <X aria-hidden />
              </Button>
            </TooltipTrigger>
            <TooltipContent>{t('bots.templates.clearSearch', 'Clear search')}</TooltipContent>
          </Tooltip>
        ) : null}
      </div>
      <Select
        value={category ?? 'all'}
        onValueChange={(value) =>
          updateFilter(query, BOT_TEMPLATE_CATEGORIES.find((option) => option === value) ?? null)
        }
      >
        <Tooltip>
          <TooltipTrigger asChild>
            <SelectTrigger
              aria-label={filterLabel}
              aria-description={categoryLabel}
              size="xs"
              className="h-9 max-w-[48%] min-w-0"
            >
              <SelectValue>
                <CategoryIcon aria-hidden />
                <span className="truncate @max-[28rem]/bot-toolbar:sr-only">{categoryLabel}</span>
              </SelectValue>
            </SelectTrigger>
          </TooltipTrigger>
          <TooltipContent>
            {filterLabel} · {categoryLabel}
          </TooltipContent>
        </Tooltip>
        <SelectContent position="popper" align="end">
          <SelectItem value="all">
            <LayoutGrid aria-hidden />
            {t('bots.templates.allCategories', 'All')}
          </SelectItem>
          {BOT_TEMPLATE_CATEGORIES.map((option) => {
            const Icon = CATEGORY_ICONS[option]
            return (
              <SelectItem key={option} value={option}>
                <Icon aria-hidden />
                <span className="truncate">{label(option)}</span>
              </SelectItem>
            )
          })}
        </SelectContent>
      </Select>
    </div>
  )
}
