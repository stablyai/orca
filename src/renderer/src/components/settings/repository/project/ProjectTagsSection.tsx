import { useEffect, useMemo, useRef, useState } from 'react'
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

function sameTags(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((tag, index) => tag === right[index])
}

export function ProjectTagsSection({
  project,
  updateProject,
  forceVisible = false
}: ProjectTagsSectionProps): React.JSX.Element | null {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  // Why: a save can outlive its project here, so each project tracks its own pending save.
  const [savingProjectIds, setSavingProjectIds] = useState<ReadonlySet<string>>(new Set())
  const [saveFailed, setSaveFailed] = useState(false)
  // Why: the project prop only reflects a save after the store re-renders, so later edits build on this confirmed list.
  const [confirmedTags, setConfirmedTags] = useState<string[] | null>(null)
  const savingProjectIdsRef = useRef<ReadonlySet<string>>(savingProjectIds)
  const confirmedTagsRef = useRef<string[] | null>(null)
  const projects = useAppStoreKey('projects')
  const storedTags = project ? projectTags(project) : []
  const storedTagsKey = JSON.stringify(storedTags)
  const projectId = project?.id ?? null
  const projectIdRef = useRef(projectId)
  const storedTagsKeyRef = useRef(storedTagsKey)
  const saving = projectId !== null && savingProjectIds.has(projectId)
  const catalogTags = useMemo(() => collectProjectTagCatalog(projects), [projects])

  useEffect(() => {
    projectIdRef.current = projectId
    confirmedTagsRef.current = null
    setConfirmedTags(null)
    setSaveFailed(false)
  }, [projectId])

  // Why: once the store moves it holds this save or a newer edit, so the confirmed list must not hide it.
  useEffect(() => {
    storedTagsKeyRef.current = storedTagsKey
    confirmedTagsRef.current = null
    setConfirmedTags(null)
  }, [storedTagsKey])

  if (!project || !updateProject) {
    return null
  }

  const assigned = confirmedTags ?? storedTags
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

  const currentTags = (): string[] => confirmedTagsRef.current ?? storedTags

  const markSaving = (id: string, pending: boolean): void => {
    const ids = new Set(savingProjectIdsRef.current)
    if (pending) {
      ids.add(id)
    } else {
      ids.delete(id)
    }
    savingProjectIdsRef.current = ids
    setSavingProjectIds(ids)
  }

  const save = async (next: string[]): Promise<boolean> => {
    const targetProjectId = project.id
    const storedKeyBeforeSave = storedTagsKeyRef.current
    markSaving(targetProjectId, true)
    setSaveFailed(false)
    let saved = false
    try {
      saved = (await updateProject(targetProjectId, { tags: normalizeProjectTags(next) })) !== false
    } catch {
      saved = false
    }
    markSaving(targetProjectId, false)
    // Why: the pane stays mounted when a repo moves to another project, so a late result must not touch that project's tags.
    if (projectIdRef.current !== targetProjectId) {
      return false
    }
    if (saved) {
      if (storedTagsKeyRef.current === storedKeyBeforeSave) {
        confirmedTagsRef.current = next
        setConfirmedTags(next)
      }
    } else {
      setSaveFailed(true)
    }
    return saved
  }

  const commit = async (raw: string): Promise<void> => {
    if (savingProjectIdsRef.current.has(project.id)) {
      return
    }
    const current = currentTags()
    const next = normalizeProjectTags([...current, raw])
    if (sameTags(next, current)) {
      return
    }
    if (await save(next)) {
      setQuery('')
      setOpen(false)
    }
  }

  const remove = async (tag: string): Promise<void> => {
    if (savingProjectIdsRef.current.has(project.id)) {
      return
    }
    await save(currentTags().filter((entry) => entry !== tag))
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
              disabled={saving || assigned.length >= MAX_PROJECT_TAGS}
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
                disabled={saving}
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
                    disabled={saving}
                    onSelect={() => void commit(query)}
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
                    disabled={saving}
                    onSelect={() => void commit(tag)}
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
                disabled={saving}
                aria-label={t('settings.project.tags.remove', 'Remove {{tag}}', { tag })}
                onClick={() => void remove(tag)}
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
      {saveFailed ? (
        <p role="alert" className="text-settings-detail text-destructive">
          {t('settings.project.tags.saveFailed', 'Could not save tags. Try again.')}
        </p>
      ) : null}
    </SearchableSetting>
  )
}
