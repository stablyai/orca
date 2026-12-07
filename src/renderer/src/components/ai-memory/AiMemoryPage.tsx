import { useMemo, useState } from 'react'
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
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { consumePendingAiMemoryHostTarget } from '@/runtime/ai-memory/ai-memory-client'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { RailPage } from '@/components/rail-page/RailPage'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import {
  SettingsHostScopePicker,
  shouldShowSettingsHostScopePicker
} from '@/components/settings/host-scope/SettingsHostScopePicker'
import { resolveSettingsHostScope } from '@/components/settings/host-scope/settings-host-scope'
import { AiMemoryCreatePageDialog } from './AiMemoryCreatePageDialog'
import { AiMemoryExportDialog } from './AiMemoryExportDialog'
import { AiMemoryImportDialog } from './AiMemoryImportDialog'
import { AiMemoryLinkProjectDialog } from './AiMemoryLinkProjectDialog'
import { AiMemoryMaintenanceDialogs } from './AiMemoryMaintenanceDialogs'
import {
  AiMemoryHostUnavailableState,
  AiMemoryLoadingState,
  AiMemoryOfflineState,
  AiMemoryUnsupportedHostState
} from './AiMemoryPageStates'
import { AiMemoryPageViewer } from './AiMemoryPageViewer'
import { AiMemoryProjectRail } from './AiMemoryProjectRail'
import { useAiMemoryController } from './use-ai-memory-controller'

const MAINTENANCE_ACTION_IDS: readonly AiMemoryMaintenanceAction[] = [
  'lint',
  'forget-sweep',
  'curator',
  'auto-improve-report',
  'compact',
  'bootstrap'
]

export default function AiMemoryPage(): React.JSX.Element {
  const t = useTranslate()
  const openSettingsPage = useAppStore((state) => state.openSettingsPage)
  const openSettingsTarget = useAppStore((state) => state.openSettingsTarget)
  const runtimeEnvironments = useAppStore((state) => state.runtimeEnvironments)
  const [hostChoice, setHostChoice] = useState<RuntimeClientTarget | null>(() =>
    consumePendingAiMemoryHostTarget()
  )

  const hostScope = useMemo(
    () =>
      resolveSettingsHostScope({
        choice: hostChoice,
        defaultEnvironmentId: null,
        savedEnvironmentIds: runtimeEnvironments.map((env) => env.id),
        catalogHydrated: true
      }),
    [hostChoice, runtimeEnvironments]
  )

  const openAiMemorySettings = (): void => {
    openSettingsTarget({ pane: 'ai-memory', repoId: null })
    openSettingsPage()
  }
  const ctrl = useAiMemoryController(hostScope.target, hostScope.available)

  const [linkDialogOpen, setLinkDialogOpen] = useState(false)
  const [linkDialogRepoId, setLinkDialogRepoId] = useState<string | null>(null)
  const [importDialogOpen, setImportDialogOpen] = useState(false)
  const [exportDialogOpen, setExportDialogOpen] = useState(false)
  const [createDialogOpen, setCreateDialogOpen] = useState(false)
  const [compactConfirmOpen, setCompactConfirmOpen] = useState(false)

  const maintenanceLabels: Record<AiMemoryMaintenanceAction, string> = {
    lint: t('aiMemory.maintenance.lint', 'Lint wiki'),
    'forget-sweep': t('aiMemory.maintenance.forgetSweep', 'Forget sweep'),
    curator: t('aiMemory.maintenance.curator', 'Curator report'),
    'auto-improve-report': t('aiMemory.maintenance.autoImproveReport', 'Auto-improve report'),
    compact: t('aiMemory.maintenance.compact', 'Compact database'),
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
          {shouldShowSettingsHostScopePicker(hostScope, runtimeEnvironments) ? (
            <SettingsHostScopePicker
              scope={hostScope}
              environments={runtimeEnvironments}
              onChoose={setHostChoice}
            />
          ) : null}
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
                      onSelect={() => {
                        if (actionId === 'compact') {
                          setCompactConfirmOpen(true)
                        } else {
                          void ctrl.runMaintenance(actionId)
                        }
                      }}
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
            disabled={!ctrl.snapshot}
            onClick={() => {
              setLinkDialogRepoId(null)
              setLinkDialogOpen(true)
            }}
          >
            <Link2 className="mr-1.5 size-3.5" />
            {t('aiMemory.page.linkProject', 'Link project')}
          </Button>

          {status?.webUiUrl && hostScope.target.kind === 'local' ? (
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              title={t('aiMemory.page.openWebUi', 'Open Web UI')}
              onClick={() => void openAppHttpLink(status.webUiUrl!)}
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
              void ctrl.loadPagesForScope(ctrl.selectedScope, true)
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

      {!hostScope.available ? (
        <AiMemoryHostUnavailableState />
      ) : ctrl.loading ? (
        <AiMemoryLoadingState />
      ) : ctrl.unsupportedHost ? (
        <AiMemoryUnsupportedHostState onRetry={() => void ctrl.loadSnapshot()} />
      ) : !ctrl.snapshot || !status?.running ? (
        <AiMemoryOfflineState
          target={hostScope.target}
          status={status}
          error={ctrl.connectionError ?? status?.error}
          onOpenSettings={openAiMemorySettings}
          onRetry={() => void ctrl.loadSnapshot()}
          onSetupCompleted={() => void ctrl.loadSnapshot()}
        />
      ) : (
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <AiMemoryProjectRail
            linkedRepos={ctrl.snapshot.linkedRepos}
            remoteProjects={ctrl.snapshot.projects}
            selectedScope={ctrl.selectedScope}
            onSelectScope={(scope) => {
              ctrl.setSelectedScope(scope)
              ctrl.clearSearch()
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
              if (!value.trim()) {
                ctrl.clearSearch()
              } else {
                ctrl.setSearchQuery(value)
              }
            }}
            onSearchSubmit={(value) => void ctrl.runSearch(value)}
            onClearSearch={ctrl.clearSearch}
          />

          <AiMemoryPageViewer
            key={`${ctrl.targetKey}:${ctrl.selectedScope?.workspace ?? ''}:${ctrl.selectedScope?.project ?? ''}:${ctrl.selectedPagePath ?? ''}`}
            target={hostScope.target}
            workspace={ctrl.selectedScope?.workspace ?? 'default'}
            project={ctrl.selectedScope?.project ?? ''}
            page={ctrl.pageDetail}
            loading={ctrl.pageLoading}
            onSelectRelated={(path) => ctrl.setSelectedPagePath(path)}
            onSaved={(updated) => {
              if (ctrl.selectedScope) {
                ctrl.handlePageSaved(ctrl.targetKey, ctrl.selectedScope, updated)
              }
            }}
            onDeleted={async (deletedPath) => {
              if (ctrl.selectedScope) {
                await ctrl.handlePageDeleted(ctrl.targetKey, ctrl.selectedScope, deletedPath)
              }
            }}
          />
        </div>
      )}

      {ctrl.snapshot ? (
        <AiMemoryLinkProjectDialog
          target={hostScope.target}
          open={linkDialogOpen}
          onOpenChange={setLinkDialogOpen}
          repos={ctrl.snapshot.linkedRepos}
          projects={ctrl.snapshot.projects}
          defaultWorkspace={activeConfig?.defaultWorkspace ?? 'default'}
          initialRepoId={linkDialogRepoId}
          initialRemoteProject={
            ctrl.selectedScope
              ? { workspace: ctrl.selectedScope.workspace, project: ctrl.selectedScope.project }
              : null
          }
          onLinked={async (linked) => {
            if (linked) {
              ctrl.setSelectedScope(linked)
            }
            await ctrl.loadSnapshot()
          }}
        />
      ) : null}

      {ctrl.selectedScope ? (
        <>
          <AiMemoryImportDialog
            target={hostScope.target}
            open={importDialogOpen}
            onOpenChange={setImportDialogOpen}
            workspace={ctrl.selectedScope.workspace}
            project={ctrl.selectedScope.project}
            onImported={() => ctrl.loadPagesForScope(ctrl.selectedScope, true)}
          />
          <AiMemoryExportDialog
            target={hostScope.target}
            open={exportDialogOpen}
            onOpenChange={setExportDialogOpen}
            workspace={ctrl.selectedScope.workspace}
            project={ctrl.selectedScope.project}
          />
          <AiMemoryCreatePageDialog
            target={hostScope.target}
            open={createDialogOpen}
            onOpenChange={setCreateDialogOpen}
            workspace={ctrl.selectedScope.workspace}
            project={ctrl.selectedScope.project}
            existingPaths={ctrl.pages.map((p) => p.path)}
            onCreated={async (pagePath) => {
              await ctrl.loadPagesForScope(ctrl.selectedScope, true)
              ctrl.setSelectedPagePath(pagePath)
            }}
          />
        </>
      ) : null}
      <AiMemoryMaintenanceDialogs
        compactConfirmOpen={compactConfirmOpen}
        onCompactConfirmOpenChange={setCompactConfirmOpen}
        onConfirmCompact={() => void ctrl.runMaintenance('compact')}
        report={ctrl.maintenanceReport}
        reportTitle={
          ctrl.maintenanceReport
            ? maintenanceLabels[ctrl.maintenanceReport.action]
            : t('aiMemory.page.maintain', 'Maintain')
        }
        onCloseReport={ctrl.clearMaintenanceReport}
      />
    </RailPage>
  )
}
