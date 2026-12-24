import { useMemo, useState } from 'react'
import { Plus, X } from 'lucide-react'
import type { Project, ProjectUpdateArgs } from '../../../../../../shared/project/project-types'
import {
  collectProjectTagCatalog,
  MAX_PROJECT_TAGS,
  normalizeProjectTag,
  normalizeProjectTags,
  projectTags
} from '../../../../../../shared/project/project-tags'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { Badge } from '../../../ui/badge'
import { Button } from '../../../ui/button'
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from '../../../ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '../../../ui/popover'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { searchKeywords } from '../../search/settings-search-keywords'

type ProjectTagsSectionProps = {
  project: Project | null
  updateProject?: (
    projectId: string,
    updates: ProjectUpdateArgs['updates']
  ) => void | Promise<unknown>
  forceVisible?: boolean
}

export function ProjectTagsSection({
  project,
  updateProject,
  forceVisible = false
}: ProjectTagsSectionProps): React.JSX.Element | null {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const projects = useAppStoreKey('projects')
  const assigned = project ? projectTags(project) : []
  const catalogTags = useMemo(() => collectProjectTagCatalog(projects), [projects])
  if (!project || !updateProject) {
    return null
  }

  const title = t('settings.project.tags.title', 'Tags')
  const description = t(
    'settings.project.tags.description',
    'Reusable labels for this project. Bots can read them from the CLI.'
  )
  const needle = query.trim().toLowerCase()
  const unusedCatalog = catalogTags.filter(
    (tag) => !assigned.includes(tag) && (!needle || tag.includes(needle))
  )
  const queryTag = normalizeProjectTag(query)
  const canAddLiteral =
    queryTag !== null && !assigned.includes(queryTag) && assigned.length < MAX_PROJECT_TAGS
  const showLiteralItem = queryTag !== null && canAddLiteral && !unusedCatalog.includes(queryTag)

  const save = (next: string[]): void => {
    void updateProject(project.id, { tags: normalizeProjectTags(next) })
  }

  const commit = (raw: string): void => {
    const next = normalizeProjectTags([...assigned, raw])
    if (next.length === assigned.length && next.every((tag, index) => tag === assigned[index])) {
      return
    }
    save(next)
    setQuery('')
    setOpen(false)
  }

  return (
    <SearchableSetting
      title={title}
      description={description}
      keywords={searchKeywords(
        [
          ['settings.project.tags.title', 'Tags'],
          ['settings.project.search.labels', 'labels'],
          ['settings.project.search.categories', 'categories']
        ],
        t
      )}
      className="space-y-2 py-3.5"
      forceVisible={forceVisible}
    >
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm font-semibold">{title}</p>
        <Popover
          open={open}
          onOpenChange={(nextOpen) => {
            setOpen(nextOpen)
            if (!nextOpen) {
              setQuery('')
            }
          }}
        >
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={assigned.length >= MAX_PROJECT_TAGS}
            >
              <Plus />
              {t('settings.project.tags.add', 'Add tag')}
            </Button>
          </PopoverTrigger>
          <PopoverContent align="end" tone="panel" className="w-72">
            <Command shouldFilter={false}>
              <CommandInput
                placeholder={t('settings.project.tags.placeholder', 'Type a tag and press Enter')}
                value={query}
                onValueChange={setQuery}
              />
              <CommandList>
                <CommandEmpty>
                  {t(
                    'settings.project.tags.noneMatching',
                    'No matching tags. Keep typing to add one.'
                  )}
                </CommandEmpty>
                {showLiteralItem ? (
                  <CommandItem
                    value={`__literal__:${queryTag}`}
                    density="workspace"
                    onSelect={() => commit(query)}
                  >
                    <Plus className="size-3.5 text-muted-foreground" />
                    <span>
                      {t('settings.project.tags.addLiteral', 'Add')}{' '}
                      <code className="rounded bg-muted px-1 py-0.5 font-mono text-2xs">
                        {queryTag}
                      </code>
                    </span>
                  </CommandItem>
                ) : null}
                {unusedCatalog.map((tag) => (
                  <CommandItem
                    key={tag}
                    value={tag}
                    density="workspace"
                    onSelect={() => commit(tag)}
                  >
                    <span className="truncate font-mono">{tag}</span>
                  </CommandItem>
                ))}
              </CommandList>
            </Command>
          </PopoverContent>
        </Popover>
      </div>
      {assigned.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {assigned.map((tag) => (
            <Badge key={tag} variant="compactOutline">
              <span className="font-mono">{tag}</span>
              <Button
                type="button"
                variant="ghost-muted-destructive"
                size="icon-xs"
                aria-label={t('settings.project.tags.remove', 'Remove {{tag}}', { tag })}
                onClick={() => save(assigned.filter((entry) => entry !== tag))}
              >
                <X />
              </Button>
            </Badge>
          ))}
        </div>
      ) : (
        <p className="text-settings-detail text-muted-foreground">
          {t('settings.project.tags.empty', 'No tags yet')}
        </p>
      )}
    </SearchableSetting>
  )
}
