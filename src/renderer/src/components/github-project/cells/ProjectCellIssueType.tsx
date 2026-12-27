import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import React, { useEffect, useState, useSyncExternalStore } from 'react'
import { useShallow } from '@/store/shallow'
import { CircleDot } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import {
  lookupReposBySlugFromCache,
  subscribeRepoSlugCache
} from '@/lib/workspace/catalog/repo-slug-cache'
import { runtimeTargetForRepoOwner } from '@/lib/workspace/ownership/repo-runtime-owner'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { gitHubSlugApiForTarget } from '@/runtime/repository-github/github-slug-owner-api'
import { useAppStore } from '@/store/index'
import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import type {
  GitHubIssueType,
  GitHubProjectRow
} from '../../../../../shared/github/projects/project-types'
import { projectViewErrorMessage } from '../auth-errors/project-view-error-copy'
import { chipStyle, colorHex, singleSelectChipColors } from './project-cell-chip-colors'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'
import { errorMessage } from '#shared/errors/error-message'

export function ProjectIssueTypeCell({
  row,
  editable,
  sourceHost,
  sourceTarget,
  onEditIssueType
}: {
  row: GitHubProjectRow
  editable: boolean
  sourceHost?: string
  sourceTarget: RuntimeClientTarget
  onEditIssueType?: (issueType: GitHubIssueType | null) => void
}): React.JSX.Element {
  const t = useTranslate()
  const issueType = row.content.issueType
  const [open, setOpen] = useState(false)
  const [options, setOptions] = useState<GitHubIssueType[]>([])
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [owner, repo] = (row.content.repository ?? '').split('/')
  // Closed cells stay unsubscribed: a table mounts one per row, and only the open popover needs the owner.
  const repos = useAppStoreKeyWhen(open, 'repos', (value) => value, null)
  const matchedRepoId = useSyncExternalStore(
    repos ? subscribeRepoSlugCache : subscribeToNothing,
    () =>
      repos
        ? (lookupReposBySlugFromCache(repos, row.content.repository, sourceHost)[0]?.id ?? null)
        : null
  )
  const ownerTarget = useAppStore(
    useShallow((state) => (matchedRepoId ? runtimeTargetForRepoOwner(state, matchedRepoId) : null))
  )

  useEffect(() => {
    if (!open || !owner || !repo) {
      return
    }
    let cancelled = false
    setLoading(true)
    setLoadError(null)
    setOptions([])
    const target = ownerTarget ?? sourceTarget
    const request = gitHubSlugApiForTarget(target).listIssueTypesBySlug({
      owner,
      repo,
      ...(sourceHost ? { host: sourceHost } : {})
    })
    void request
      .then((result) => {
        if (cancelled) {
          return
        }
        if (result.ok) {
          setOptions(result.types)
        } else {
          setLoadError(projectViewErrorMessage(result.error, { host: sourceHost }))
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setLoadError(readIpcErrorDetail(error) ?? (errorMessage(error) || String(error)))
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false)
        }
      })
    return () => {
      cancelled = true
    }
  }, [open, owner, ownerTarget, repo, sourceHost, sourceTarget])

  const trigger = (
    <span className="inline-flex items-center gap-1 text-xs">
      <CircleDot className="size-3.5 shrink-0 text-muted-foreground" />
      {issueType ? (
        <span
          className="inline-flex items-center rounded-md px-1.5 py-0.5 text-[10px] font-medium leading-none text-[var(--github-project-chip-fg-light)] dark:text-[var(--github-project-chip-fg-dark)]"
          style={chipStyle(singleSelectChipColors(issueType.color ?? ''))}
        >
          {issueType.name}
        </span>
      ) : (
        <span className="text-muted-foreground">
          {t('auto.components.github.project.ProjectCell.c5f949e489', 'Issue')}
        </span>
      )}
    </span>
  )
  if (!editable) {
    return <div>{trigger}</div>
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={t('auto.components.github.project.ProjectCell.c7b059cf07', 'Issue type')}
          className="flex h-full w-full cursor-pointer items-center px-1 text-left"
        >
          {trigger}
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-64" align="start" wheelScroll>
        <div className="popover-scroll-content scrollbar-sleek p-1">
          {!owner || !repo ? (
            <ProjectIssueTypeMessage
              message={t(
                'auto.components.github.project.ProjectCell.54cac64427',
                'Row has no repo slug.'
              )}
            />
          ) : loading ? (
            <ProjectIssueTypeMessage
              message={t('auto.components.github.project.ProjectCell.2219e945ef', 'Loading…')}
            />
          ) : loadError !== null ? (
            <div className="px-2 py-1 text-xs text-destructive wrap-anywhere">{loadError}</div>
          ) : options.length === 0 ? (
            <ProjectIssueTypeMessage
              message={t(
                'auto.components.github.project.ProjectCell.943b3dadc9',
                'This repo has no Issue Types.'
              )}
            />
          ) : (
            options.map((option) => (
              <button
                key={option.id}
                type="button"
                className="flex w-full items-start gap-2 rounded px-2 py-1 text-left text-xs hover:bg-muted/50"
                onClick={() => {
                  onEditIssueType?.(option)
                  setOpen(false)
                }}
              >
                <span
                  className="mt-1 inline-block size-2 shrink-0 rounded-full"
                  style={{ background: colorHex(option.color ?? '') || '#8b949e' }}
                />
                <span className="min-w-0">
                  <span className="block truncate">{option.name}</span>
                  {option.description ? (
                    <span className="block truncate text-[10px] text-muted-foreground">
                      {option.description}
                    </span>
                  ) : null}
                </span>
              </button>
            ))
          )}
          {issueType ? (
            <button
              type="button"
              className="mt-1 w-full rounded px-2 py-1 text-left text-xs text-muted-foreground hover:bg-muted/50"
              onClick={() => {
                onEditIssueType?.(null)
                setOpen(false)
              }}
            >
              {t('auto.components.github.project.ProjectCell.ebde486e3c', 'Clear')}
            </button>
          ) : null}
        </div>
      </PopoverContent>
    </Popover>
  )
}

function ProjectIssueTypeMessage({ message }: { message: string }): React.JSX.Element {
  return <div className="px-2 py-1 text-xs text-muted-foreground">{message}</div>
}
