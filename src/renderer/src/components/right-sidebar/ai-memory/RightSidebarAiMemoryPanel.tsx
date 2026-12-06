import { useMemo, useState } from 'react'
import {
  Brain,
  FilePlus2,
  FileText,
  Loader2,
  Maximize2,
  Pin,
  RefreshCw,
  Search,
  Settings,
  X
} from 'lucide-react'
import type { AiMemoryPageSummary } from '../../../../../shared/ai-memory/ai-memory-types'
import { AiMemoryCreatePageDialog } from '@/components/ai-memory/AiMemoryCreatePageDialog'
import { AiMemorySetupActions } from '@/components/ai-memory/AiMemorySetupActions'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { RightSidebarAiMemoryPageDetail } from './RightSidebarAiMemoryPageDetail'
import { useRightSidebarAiMemory } from './use-right-sidebar-ai-memory'

function groupPagesByKind(pages: AiMemoryPageSummary[]): [string, AiMemoryPageSummary[]][] {
  const groups = new Map<string, AiMemoryPageSummary[]>()
  for (const page of pages) {
    const key = page.kind || 'notes'
    const list = groups.get(key) ?? []
    list.push(page)
    groups.set(key, list)
  }
  return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b))
}

export default function RightSidebarAiMemoryPanel(): React.JSX.Element {
  const t = useTranslate()
  const openAiMemoryPage = useAppStore((s) => s.openAiMemoryPage)
  const openSettingsTarget = useAppStore((s) => s.openSettingsTarget)
  const [createOpen, setCreateOpen] = useState(false)

  const state = useRightSidebarAiMemory()
  const workspaceOptions = useMemo(
    () => state.projectOptions.filter((item) => item.inActiveWorkspace),
    [state.projectOptions]
  )
  const otherOptions = useMemo(
    () => state.projectOptions.filter((item) => !item.inActiveWorkspace),
    [state.projectOptions]
  )
  const groupedPages = useMemo(() => groupPagesByKind(state.pages), [state.pages])

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
      <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-[11px] font-semibold uppercase tracking-wider text-foreground">
            {t('aiMemory.rightSidebar.header', 'AI Memory')}
          </span>
          {state.isMultiRoot && workspaceOptions.length > 1 ? (
            <Badge variant="secondary">
              <span className="text-3xs tabular-nums">{workspaceOptions.length}</span>
            </Badge>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          {state.activeProject && state.target ? (
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              title={t('aiMemory.page.newPage', 'New page')}
              onClick={() => setCreateOpen(true)}
            >
              <FilePlus2 className="size-3.5" />
            </Button>
          ) : null}
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            disabled={state.loadingSnapshot || state.loadingPages}
            title={t('common.refresh', 'Refresh')}
            onClick={() => void state.handleRefresh()}
          >
            <RefreshCw
              className={
                state.loadingSnapshot || state.loadingPages ? 'size-3.5 animate-spin' : 'size-3.5'
              }
            />
          </Button>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            title={t('aiMemory.rightSidebar.openFullView', 'Open AI Memory view')}
            onClick={openAiMemoryPage}
          >
            <Maximize2 className="size-3.5" />
          </Button>
        </div>
      </div>

      {!state.target ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 px-4 text-center text-xs text-muted-foreground">
          <Brain className="size-6 opacity-40" />
          <span>
            {t(
              'aiMemory.rightSidebar.noWorkspaceHost',
              'AI Memory is available for local and paired Orca server workspaces.'
            )}
          </span>
        </div>
      ) : state.unsupportedHost ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 px-4 text-center text-xs text-muted-foreground">
          <Brain className="size-6 opacity-40" />
          <span>
            {t(
              'aiMemory.page.unsupportedHostDesc',
              'This remote Orca server does not expose AI Memory RPC methods yet. Update orcad on the remote server and retry.'
            )}
          </span>
        </div>
      ) : state.loadingSnapshot && !state.snapshot ? (
        <div className="flex flex-1 items-center justify-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
          {t('aiMemory.page.loading', 'Loading AI Memory...')}
        </div>
      ) : state.bootstrapError ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2.5 px-4 text-center text-xs text-muted-foreground">
          <Brain className="size-6 opacity-40" />
          <p className="font-medium text-foreground">
            {t('aiMemory.rightSidebar.loadErrorTitle', 'Could not load AI Memory')}
          </p>
          <p className="text-2xs break-words">{state.bootstrapError}</p>
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={() => void state.handleRefresh()}
          >
            <RefreshCw className="mr-1.5 size-3" />
            {t('common.retry', 'Retry')}
          </Button>
        </div>
      ) : state.snapshot && !state.snapshot.status.running ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 px-4 text-center text-xs text-muted-foreground">
          <Brain className="size-6 opacity-40" />
          <p className="font-medium text-foreground">
            {t('aiMemory.page.offlineTitle', 'AI Memory server is not reachable')}
          </p>
          {state.snapshot.status.error ? (
            <p className="text-2xs break-words">{state.snapshot.status.error}</p>
          ) : null}
          <AiMemorySetupActions
            target={state.target}
            status={state.snapshot.status}
            compact
            onCompleted={() => void state.handleRefresh()}
          />
          <Button
            type="button"
            size="xs"
            variant="ghost"
            onClick={() => openSettingsTarget({ pane: 'ai-memory', repoId: null })}
          >
            <Settings className="mr-1.5 size-3" />
            {t('aiMemory.page.openSettings', 'Open Settings')}
          </Button>
        </div>
      ) : (
        <>
          {state.projectOptions.length > 0 ? (
            <div className="space-y-2 border-b border-border px-2.5 py-2">
              <select
                aria-label={t('aiMemory.rightSidebar.selectProject', 'Select memory project')}
                value={state.selectedKey ?? ''}
                onChange={(event) => state.setSelectedKey(event.target.value)}
                className="flex h-7 w-full rounded-md border border-input bg-background px-2 text-xs text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                {workspaceOptions.length > 0 ? (
                  <optgroup
                    label={
                      state.isMultiRoot
                        ? t('aiMemory.rightSidebar.multiRootProjects', 'Workspace repositories')
                        : t('aiMemory.rightSidebar.currentProject', 'Current workspace')
                    }
                  >
                    {workspaceOptions.map((opt) => (
                      <option key={opt.key} value={opt.key}>
                        {opt.pageCount !== undefined
                          ? `${opt.label} (${opt.pageCount})`
                          : opt.label}
                      </option>
                    ))}
                  </optgroup>
                ) : null}
                {otherOptions.length > 0 ? (
                  <optgroup label={t('aiMemory.rightSidebar.otherProjects', 'Other host projects')}>
                    {otherOptions.map((opt) => (
                      <option key={opt.key} value={opt.key}>
                        {opt.pageCount !== undefined
                          ? `${opt.label} (${opt.pageCount})`
                          : opt.label}
                      </option>
                    ))}
                  </optgroup>
                ) : null}
              </select>

              {!state.selectedPagePath && state.activeProject ? (
                <div className="relative flex items-center">
                  <Search className="pointer-events-none absolute left-2 size-3.5 text-muted-foreground" />
                  <input
                    type="text"
                    value={state.searchQuery}
                    onChange={(event) => void state.runSearch(event.target.value)}
                    placeholder={t('aiMemory.rightSidebar.searchPlaceholder', 'Search memories...')}
                    className="flex h-7 w-full rounded-md border border-input bg-background pl-7 pr-7 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  />
                  {state.searchQuery ? (
                    <button
                      type="button"
                      onClick={() => void state.runSearch('')}
                      aria-label={t('common.clear', 'Clear')}
                      className="absolute right-2 text-muted-foreground hover:text-foreground"
                    >
                      <X className="size-3" />
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}

          {!state.activeProject ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 px-4 text-center text-xs text-muted-foreground">
              <Brain className="size-6 opacity-40" />
              <p>
                {t(
                  'aiMemory.rightSidebar.noProjects',
                  'No AI Memory projects found on this host yet.'
                )}
              </p>
              <Button type="button" size="xs" variant="outline" onClick={openAiMemoryPage}>
                {t('aiMemory.rightSidebar.openFullView', 'Open AI Memory view')}
              </Button>
            </div>
          ) : state.selectedPagePath ? (
            <RightSidebarAiMemoryPageDetail
              key={`${state.targetKey ?? ''}:${state.activeProject.key}:${state.selectedPagePath}`}
              target={state.target}
              workspace={state.activeProject.workspace}
              project={state.activeProject.project}
              page={state.pageDetail}
              loading={state.loadingPage}
              onBack={state.closePage}
              onSelectRelated={(path) => void state.openPage(path)}
              onSaved={(updated) => {
                if (state.activeProject) {
                  state.handlePageSaved(state.targetKey, state.activeProject, updated)
                }
              }}
              onDeleted={async () => {
                if (state.activeProject && state.selectedPagePath) {
                  await state.handlePageDeleted(
                    state.targetKey,
                    state.activeProject,
                    state.selectedPagePath
                  )
                }
              }}
            />
          ) : state.searching || state.loadingPages ? (
            <div className="flex flex-1 items-center justify-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="size-3.5 animate-spin" />
              {state.searching
                ? t('aiMemory.rightSidebar.searching', 'Searching...')
                : t('aiMemory.rightSidebar.loadingPages', 'Loading pages...')}
            </div>
          ) : state.searchResults ? (
            <div className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto px-2 py-2">
              {state.searchResults.length === 0 ? (
                <p className="px-2 py-4 text-center text-xs text-muted-foreground">
                  {t('aiMemory.rail.noMatches', 'No matching memory pages.')}
                </p>
              ) : (
                <div className="space-y-1">
                  {state.searchResults.map((item) => (
                    <button
                      key={`${item.workspace}/${item.project}/${item.path}`}
                      type="button"
                      onClick={() => void state.openPage(item.path)}
                      className="flex w-full flex-col gap-0.5 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-accent/50"
                    >
                      <span className="truncate text-xs font-medium text-foreground">
                        {item.title}
                      </span>
                      <span className="truncate font-mono text-3xs text-muted-foreground">
                        {item.path}
                      </span>
                      {item.snippet ? (
                        <span className="line-clamp-2 text-3xs text-muted-foreground">
                          {item.snippet}
                        </span>
                      ) : null}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : groupedPages.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 px-4 text-center text-xs text-muted-foreground">
              <FileText className="size-6 opacity-40" />
              <span>{t('aiMemory.rail.noPages', 'No pages in this project yet.')}</span>
              <Button type="button" size="xs" variant="outline" onClick={() => setCreateOpen(true)}>
                <FilePlus2 className="mr-1.5 size-3" />
                {t('aiMemory.page.newPage', 'New page')}
              </Button>
            </div>
          ) : (
            <div className="scrollbar-sleek min-h-0 flex-1 space-y-3 overflow-y-auto px-2 py-2">
              {groupedPages.map(([kind, items]) => (
                <div key={kind} className="space-y-0.5">
                  <div className="flex items-center justify-between px-2 py-0.5 text-3xs font-semibold uppercase tracking-wider text-muted-foreground">
                    <span>{kind}</span>
                    <span className="tabular-nums">{items.length}</span>
                  </div>
                  {items.map((page) => (
                    <button
                      key={page.path}
                      type="button"
                      onClick={() => void state.openPage(page.path)}
                      className="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent/50"
                    >
                      <FileText className="size-3.5 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 flex-1 truncate">{page.title}</span>
                      {page.pinned ? (
                        <Pin className="size-3 shrink-0 text-muted-foreground" />
                      ) : null}
                    </button>
                  ))}
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {state.activeProject && state.target ? (
        <AiMemoryCreatePageDialog
          target={state.target}
          open={createOpen}
          onOpenChange={setCreateOpen}
          workspace={state.activeProject.workspace}
          project={state.activeProject.project}
          existingPaths={state.pages.map((p) => p.path)}
          onCreated={async (pagePath) => {
            if (state.activeProject) {
              await state.handlePageCreated(state.targetKey, state.activeProject, pagePath)
            }
          }}
        />
      ) : null}
    </div>
  )
}
