import { useState } from 'react'
import {
  Brain,
  CheckCircle2,
  Download,
  ExternalLink,
  FilePlus2,
  Link2,
  Loader2,
  RefreshCw,
  Settings,
  Sparkles,
  Upload,
  XCircle
} from 'lucide-react'
import type { AiMemoryMaintenanceAction } from '../../../../shared/ai-memory/ai-memory-types'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { RailPage } from '@/components/rail-page/RailPage'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { AiMemoryCreatePageDialog } from './AiMemoryCreatePageDialog'
import { AiMemoryExportDialog } from './AiMemoryExportDialog'
import { AiMemoryImportDialog } from './AiMemoryImportDialog'
import { AiMemoryLinkProjectDialog } from './AiMemoryLinkProjectDialog'
import { AiMemoryPageViewer } from './AiMemoryPageViewer'
import { AiMemoryProjectRail } from './AiMemoryProjectRail'
import { useAiMemoryController } from './use-ai-memory-controller'

const MAINTENANCE_ACTION_IDS: readonly AiMemoryMaintenanceAction[] = [
  'lint',
  'consolidate',
  'auto-improve',
  'forget-sweep',
  'reindex',
  'bootstrap'
]

export default function AiMemoryPage(): React.JSX.Element {
  const t = useTranslate()
  const openSettingsPage = useAppStore((state) => state.openSettingsPage)
  const openSettingsTarget = useAppStore((state) => state.openSettingsTarget)
  const openAiMemorySettings = (): void => {
    openSettingsTarget({ pane: 'ai-memory', repoId: null })
    openSettingsPage()
  }
  const ctrl = useAiMemoryController()

  const [linkDialogOpen, setLinkDialogOpen] = useState(false)
  const [linkDialogRepoId, setLinkDialogRepoId] = useState<string | null>(null)
  const [importDialogOpen, setImportDialogOpen] = useState(false)
  const [exportDialogOpen, setExportDialogOpen] = useState(false)
  const [createDialogOpen, setCreateDialogOpen] = useState(false)

  const maintenanceLabels: Record<AiMemoryMaintenanceAction, string> = {
    lint: t('aiMemory.maintenance.lint', 'Lint wiki'),
    consolidate: t('aiMemory.maintenance.consolidate', 'Consolidate sessions'),
    'auto-improve': t('aiMemory.maintenance.autoImprove', 'Auto-improve'),
    'forget-sweep': t('aiMemory.maintenance.forgetSweep', 'Forget sweep'),
    reindex: t('aiMemory.maintenance.reindex', 'Reindex SQLite'),
    bootstrap: t('aiMemory.maintenance.bootstrap', 'Bootstrap from repo')
  }

  const status = ctrl.snapshot?.status
  const activeConfig = ctrl.snapshot
    ? ctrl.snapshot.config.providers[ctrl.snapshot.config.activeProviderId]
    : undefined

  return (
    <RailPage as="main" aria-label={t('aiMemory.page.title', 'AI Memory')}>
      <header className="flex h-[52px] shrink-0 items-center justify-between gap-3 border-b border-border px-(--rail-page-gutter)">
        <div className="flex min-w-0 items-center gap-2.5">
          <Brain className="size-4 shrink-0 text-foreground" />
          <h1 className="truncate text-sm font-medium text-foreground">
            {t('aiMemory.page.title', 'AI Memory')}
          </h1>
          {status ? (
            <Badge variant="outline">
              <span className="inline-flex items-center gap-1">
                {status.running ? (
                  <CheckCircle2 className="size-3" />
                ) : (
                  <XCircle className="size-3 text-muted-foreground" />
                )}
                {status.providerName}
              </span>
            </Badge>
          ) : null}
          {ctrl.selectedScope ? (
            <span className="hidden truncate font-mono text-2xs text-muted-foreground md:inline">
              {ctrl.selectedScope.workspace}/{ctrl.selectedScope.project}
            </span>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {ctrl.selectedScope ? (
            <>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setCreateDialogOpen(true)}
              >
                <FilePlus2 className="mr-1.5 size-3.5" />
                {t('aiMemory.page.newPage', 'New page')}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => setImportDialogOpen(true)}
              >
                <Upload className="mr-1.5 size-3.5" />
                {t('aiMemory.page.import', 'Import')}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => setExportDialogOpen(true)}
              >
                <Download className="mr-1.5 size-3.5" />
                {t('aiMemory.page.export', 'Export')}
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={ctrl.runningMaintenance !== null}
                  >
                    {ctrl.runningMaintenance ? (
                      <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="mr-1.5 size-3.5" />
                    )}
                    {t('aiMemory.page.maintain', 'Maintain')}
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {MAINTENANCE_ACTION_IDS.map((actionId) => (
                    <DropdownMenuItem
                      key={actionId}
                      onSelect={() => void ctrl.runMaintenance(actionId)}
                    >
                      {maintenanceLabels[actionId]}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            </>
          ) : null}

          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => {
              setLinkDialogRepoId(null)
              setLinkDialogOpen(true)
            }}
          >
            <Link2 className="mr-1.5 size-3.5" />
            {t('aiMemory.page.linkProject', 'Link project')}
          </Button>

          {status?.webUiUrl ? (
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              title={t('aiMemory.page.openWebUi', 'Open Web UI')}
              onClick={() => void window.api.shell.openUrl(status.webUiUrl!)}
            >
              <ExternalLink className="size-3.5" />
            </Button>
          ) : null}

          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            title={t('common.refresh', 'Refresh')}
            onClick={() => {
              void ctrl.loadSnapshot()
              void ctrl.loadPagesForScope(ctrl.selectedScope)
            }}
          >
            <RefreshCw className="size-3.5" />
          </Button>

          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            title={t('aiMemory.page.settings', 'AI Memory settings')}
            onClick={openAiMemorySettings}
          >
            <Settings className="size-3.5" />
          </Button>
        </div>
      </header>

      {ctrl.loading || !ctrl.snapshot ? (
        <div className="flex flex-1 items-center justify-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
          {t('aiMemory.page.loading', 'Loading AI Memory...')}
        </div>
      ) : !status?.running ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
          <Brain className="size-10 text-muted-foreground/50" />
          <div className="space-y-1">
            <h2 className="text-sm font-medium text-foreground">
              {t('aiMemory.page.offlineTitle', 'AI Memory server is not reachable')}
            </h2>
            <p className="max-w-md text-xs text-muted-foreground">
              {status?.error ??
                t(
                  'aiMemory.page.offlineDesc',
                  'Configure your server URL and binary path in AI Memory settings, then test the connection.'
                )}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Button type="button" size="sm" onClick={openAiMemorySettings}>
              <Settings className="mr-1.5 size-3.5" />
              {t('aiMemory.page.openSettings', 'Open Settings')}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void ctrl.loadSnapshot()}
            >
              <RefreshCw className="mr-1.5 size-3.5" />
              {t('common.retry', 'Retry')}
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <AiMemoryProjectRail
            linkedRepos={ctrl.snapshot.linkedRepos}
            remoteProjects={ctrl.snapshot.projects}
            selectedScope={ctrl.selectedScope}
            onSelectScope={(scope) => {
              ctrl.setSelectedScope(scope)
              ctrl.setSearchQuery('')
              ctrl.setSearchResults(null)
            }}
            onOpenLinkDialog={(repoId) => {
              setLinkDialogRepoId(repoId ?? null)
              setLinkDialogOpen(true)
            }}
            pages={ctrl.pages}
            pagesLoading={ctrl.pagesLoading}
            selectedPagePath={ctrl.selectedPagePath}
            onSelectPage={(pagePath) => ctrl.setSelectedPagePath(pagePath)}
            searchQuery={ctrl.searchQuery}
            searchResults={ctrl.searchResults}
            searching={ctrl.searching}
            onSearchChange={(value) => {
              ctrl.setSearchQuery(value)
              if (!value.trim()) {
                ctrl.setSearchResults(null)
              }
            }}
            onSearchSubmit={(value) => void ctrl.runSearch(value)}
            onClearSearch={() => {
              ctrl.setSearchQuery('')
              ctrl.setSearchResults(null)
            }}
          />

          <AiMemoryPageViewer
            workspace={ctrl.selectedScope?.workspace ?? 'default'}
            project={ctrl.selectedScope?.project ?? ''}
            page={ctrl.pageDetail}
            loading={ctrl.pageLoading}
            onSelectRelated={(path) => ctrl.setSelectedPagePath(path)}
            onSaved={(updated) => {
              ctrl.setPageDetail(updated)
              void ctrl.loadPagesForScope(ctrl.selectedScope)
            }}
            onDeleted={async () => {
              ctrl.setPageDetail(null)
              ctrl.setSelectedPagePath(null)
              await ctrl.loadPagesForScope(ctrl.selectedScope)
            }}
          />
        </div>
      )}

      {ctrl.snapshot ? (
        <AiMemoryLinkProjectDialog
          open={linkDialogOpen}
          onOpenChange={setLinkDialogOpen}
          repos={ctrl.snapshot.linkedRepos}
          projects={ctrl.snapshot.projects}
          defaultWorkspace={activeConfig?.defaultWorkspace ?? 'default'}
          initialRepoId={linkDialogRepoId}
          onLinked={ctrl.loadSnapshot}
        />
      ) : null}

      {ctrl.selectedScope ? (
        <>
          <AiMemoryImportDialog
            open={importDialogOpen}
            onOpenChange={setImportDialogOpen}
            workspace={ctrl.selectedScope.workspace}
            project={ctrl.selectedScope.project}
            onImported={() => ctrl.loadPagesForScope(ctrl.selectedScope)}
          />
          <AiMemoryExportDialog
            open={exportDialogOpen}
            onOpenChange={setExportDialogOpen}
            workspace={ctrl.selectedScope.workspace}
            project={ctrl.selectedScope.project}
          />
          <AiMemoryCreatePageDialog
            open={createDialogOpen}
            onOpenChange={setCreateDialogOpen}
            workspace={ctrl.selectedScope.workspace}
            project={ctrl.selectedScope.project}
            onCreated={async (pagePath) => {
              await ctrl.loadPagesForScope(ctrl.selectedScope)
              ctrl.setSelectedPagePath(pagePath)
            }}
          />
        </>
      ) : null}
    </RailPage>
  )
}
