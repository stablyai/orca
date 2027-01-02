import React, { useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { ExternalLink, RefreshCw, Search, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { runOnFieldLeave } from '@/components/ui/run-on-field-leave'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import ProjectPicker from '../picker/ProjectPicker'
import { projectViewQueryKey, type ProjectViewTableState } from './useProjectViewTable'
import { githubProjectHost } from '#shared/github/projects/project-identity'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { keybindingMatchesAction } from '#shared/keybindings/matching'
import { textInputOwnsComposition } from '#shared/keybindings/text-input-shortcut-policy'
import { useAppStore } from '@/store'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'

export function ProjectViewToolbar({ tableState }: { tableState: ProjectViewTableState }) {
  const t = useTranslate()
  const {
    activeProject,
    table,
    visibleTable,
    currentProjectViewKey,
    appliedQueryByView,
    currentAppliedOverride,
    loading,
    viewId,
    doFetch,
    setAppliedQueryByView,
    sourceTarget,
    sourceScope
  } = tableState
  const selectedViewUrl = table
    ? `${table.project.url}/views/${table.selectedView.number ?? ''}`
    : null
  const refreshLabel = loading
    ? t('auto.components.github.project.ProjectViewWrapper.a8fa0d2bf5', 'Refreshing')
    : t('auto.components.github.project.ProjectViewWrapper.71fb69926c', 'Refresh')
  const refresh = (): void => {
    if (!activeProject || !viewId) {
      return
    }
    void doFetch(
      {
        owner: activeProject.owner,
        ownerType: activeProject.ownerType,
        projectNumber: activeProject.number,
        host: githubProjectHost(activeProject.host),
        viewId
      },
      true,
      currentAppliedOverride
    )
  }
  return (
    <div className="flex min-w-0 flex-none flex-wrap items-center gap-2 border-b border-border/50 bg-muted/30 px-3 py-2">
      <ProjectPicker
        key={sourceScope}
        activeProject={
          activeProject
            ? {
                owner: activeProject.owner,
                ownerType: activeProject.ownerType,
                number: activeProject.number,
                host: githubProjectHost(activeProject.host),
                ...(table ? { title: table.project.title } : {})
              }
            : null
        }
        onSelect={(selection) =>
          void doFetch(
            selection,
            true,
            selection.viewId
              ? appliedQueryByView[
                  projectViewQueryKey(
                    sourceScope,
                    { ...selection, number: selection.projectNumber },
                    selection.viewId
                  )
                ]
              : undefined
          )
        }
        sourceTarget={sourceTarget}
      />
      {currentProjectViewKey ? (
        <ProjectSearchInput
          key={currentProjectViewKey}
          viewFilter={table?.selectedView.filter ?? ''}
          appliedOverride={appliedQueryByView[currentProjectViewKey]}
          onApply={(override) => {
            if (!activeProject || !viewId) {
              return
            }
            setAppliedQueryByView((previous) => {
              const next = { ...previous }
              if (override === undefined) {
                delete next[currentProjectViewKey]
              } else {
                next[currentProjectViewKey] = override
              }
              return next
            })
            void doFetch(
              {
                owner: activeProject.owner,
                ownerType: activeProject.ownerType,
                projectNumber: activeProject.number,
                host: githubProjectHost(activeProject.host),
                viewId
              },
              true,
              override
            )
          }}
        />
      ) : null}
      {table ? (
        <>
          <span className="ml-auto rounded-full border border-border/50 bg-background px-2 py-0.5 text-[11px]">
            {visibleTable?.totalCount ?? table.totalCount}
          </span>
          {visibleTable?.hiddenRows && visibleTable.rows.length > 0 ? (
            <span className="text-[11px] text-muted-foreground">
              {t('projectViews.hiddenByRepoScope', '{{count}} hidden by repository scope', {
                count: visibleTable.hiddenRows.unmatched + visibleTable.hiddenRows.unselected
              })}
            </span>
          ) : null}
          {selectedViewUrl ? (
            <Button
              variant="outline"
              size="icon"
              className="h-7 w-7"
              onClick={(event) => openAppHttpLink(selectedViewUrl, { event })}
              aria-label={t(
                'auto.components.github.project.ProjectViewWrapper.fd15491034',
                'Open view in GitHub'
              )}
            >
              <ExternalLink className="size-3.5" />
            </Button>
          ) : null}
          <Button
            variant="outline"
            size="icon"
            className="h-7 w-7 cursor-pointer disabled:pointer-events-auto disabled:cursor-wait"
            onClick={refresh}
            disabled={loading}
            aria-busy={loading}
            aria-label={refreshLabel}
            title={refreshLabel}
          >
            <RefreshCw className={cn('size-3.5', loading && 'animate-spin')} />
          </Button>
        </>
      ) : null}
    </div>
  )
}

function ProjectSearchInput({
  viewFilter,
  appliedOverride,
  onApply
}: {
  viewFilter: string
  appliedOverride: string | undefined
  onApply: (nextOverride: string | undefined) => void
}): React.JSX.Element {
  const t = useTranslate()
  const searchLabel = t(
    'auto.components.github.project.ProjectViewWrapper.067119985c',
    'GitHub search, e.g. assignee:@me is:open'
  )
  const applied = appliedOverride !== undefined ? appliedOverride : viewFilter
  // Null follows the view's filter, which arrives after the input mounts on a cold load.
  const [draft, setDraft] = useState<string | null>(null)
  const value = draft ?? applied
  const inputRef = useRef<HTMLInputElement>(null)
  const dirty = value !== applied
  const apply = (next: string): void => {
    setDraft(null)
    onApply(next === viewFilter ? undefined : next)
  }

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (
        textInputOwnsComposition(event) ||
        !keybindingMatchesAction(
          'page.search',
          event,
          getShortcutPlatform(),
          useAppStore.getState().keybindings
        )
      ) {
        return
      }
      if (document.querySelector('[role="dialog"]')) {
        return
      }
      const input = inputRef.current
      if (!input) {
        return
      }
      const target = event.target
      if (
        target instanceof HTMLElement &&
        target !== input &&
        (target instanceof HTMLInputElement ||
          target instanceof HTMLTextAreaElement ||
          target.isContentEditable)
      ) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      input.focus()
      input.select()
    }
    addAppKeyListener('keydown', onKeyDown)
    return () => removeAppKeyListener('keydown', onKeyDown)
  }, [])

  return (
    <div className="relative min-w-0 max-w-xl flex-1 basis-64">
      <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
      <Input
        ref={inputRef}
        data-github-project-search-input
        aria-label={searchLabel}
        value={value}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
            event.preventDefault()
            apply(value)
          } else if (event.key === 'Escape') {
            event.preventDefault()
            // Why: blur() runs onBlur at once; without the flush it saves the edit.
            flushSync(() => setDraft(null))
            event.currentTarget.blur()
          }
        }}
        onBlur={(event) =>
          runOnFieldLeave(event.currentTarget, () => {
            if (dirty) {
              apply(value)
            } else {
              setDraft(null)
            }
          })
        }
        placeholder={viewFilter || searchLabel}
        title={
          viewFilter
            ? t(
                'auto.components.github.project.ProjectViewWrapper.c5bc7ec007',
                'View filter: {{value0}}',
                { value0: viewFilter }
              )
            : undefined
        }
        className={cn(
          'h-7 rounded-md border-border/50 bg-background pl-8 pr-7 text-[11px]',
          dirty && 'border-amber-500/50'
        )}
      />
      {value ? (
        <button
          type="button"
          aria-label={t(
            'auto.components.github.project.ProjectViewWrapper.7245c3d7ac',
            'Clear search'
          )}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            apply('')
            inputRef.current?.focus({ preventScroll: true })
          }}
          className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground transition hover:text-foreground"
        >
          <X className="size-3.5" />
        </button>
      ) : null}
    </div>
  )
}
