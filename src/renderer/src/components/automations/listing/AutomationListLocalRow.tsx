import { automationCadenceLabel, automationNextRunDisplay } from '../details/automation-when-label'
import { useBots } from '@/lib/bot-catalog'
import { automationWebhookUrlCopy } from '@/components/bots/webhooks/automation-webhook-url'
import { automationTargetLabel } from '../authoring/automation-bot-target-label'
import { automationAgentLabel, runsOnChatAgent } from '../authoring/automation-bot-runs-in-chat'
import { automationRowExecutionHostId } from './automation-list-agent-filter'
import { recomputeOn } from '@/lib/recompute-on'
import { useHostStructuredAgentsVersion } from '@/runtime/native-chat/agent-catalogs/use-host-structured-agent'
import { AutomationWontFireMark } from '../details/AutomationWontFireNote'
import {
  capturedAutomationOwner,
  type AutomationCapturedOwner,
  type AutomationRowAction
} from '../hosts/automation-captured-owner'
import type { RuntimeEnvironmentSshBucket } from '../../../store/slices/ssh/runtime-environment-ssh'
import React from 'react'
import { Link, MessageSquare, Pause, Pencil, Play, ShieldCheck, Trash2 } from 'lucide-react'
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from '@/components/ui/context-menu'
import { AutomationBatchContextMenuContent } from './AutomationBatchContextMenu'
import {
  AutomationBatchActionsButton,
  AutomationRowActionsButton
} from './AutomationRowActionsButton'
import { MenuItem, MenuRunItem, MenuSeparator } from './AutomationListRowContextMenuItems'
import { pendingAutomationSetupReviewFromSummary } from '../authoring/automation-setup-review'
import type { SetupTrustMismatch } from '../../../../../shared/worktree/create-types'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { preloadAutomationsEditorDialog } from '../LazyAutomationsPageEditorDialog'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { cn } from '@/lib/class-names'
import type { AutomationRun } from '../../../../../shared/automations/history/automation-run'
import { getAutomationRunRepoId } from '../../../../../shared/automations/history/automation-run-identity'
import type { SshConnectionState } from '../../../../../shared/remote-runtime/ssh/ssh-types'
import type { ProjectHostSetup } from '../../../../../shared/project/project-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../shared/worktree/types'
import type { RuntimeEnvironmentStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { AutomationHostTarget } from '../hosts/automation-host-client'
import {
  getAutomationRowLastRunSnapshot,
  getLocalAutomationLastRunSnapshot
} from './automation-list-last-run'
import { AutomationListLastRunCell } from './AutomationListLastRunCell'
import { formatAutomationDateTime } from '../automation-page-parts'
import { getAutomationTargetAvailability } from '../hosts/automation-target-availability'
import { automationProjectName, type AutomationListRow } from './automation-list-row-identity'
import { formatAutomationUsageSummary } from '../runs/automation-usage-model'
import { automationsTableGridClass } from './automations-table-layout'
import { automationRowHostLabel } from './automation-list-host'
import {
  LIST_TABLE_ROW_CLASS,
  LIST_TABLE_ROW_SELECTED_CLASS,
  LIST_TABLE_STICKY_ROW_CELL_CLASS
} from '@/lib/list-interaction/list-table-layout'
import {
  isPortaledRowMenuClick,
  isRowActivationKey
} from '@/lib/list-interaction/list-row-interaction'
import { AutomationListNextRunCell } from './AutomationListNextRunCell'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { wslMovedProjectForAutomation } from '@/store/repos/wsl-moved-projects'

export type AutomationListLocalRowProps = {
  row: AutomationListRow
  capturedOwners?: ReadonlyMap<string, AutomationCapturedOwner>
  isSelected: boolean
  lastRunByAutomationId: ReadonlyMap<string, AutomationRun>
  relativeNow: number
  repoMap: ReadonlyMap<string, Repo>
  worktreeMap: ReadonlyMap<string, Worktree>
  repoForRow?: (row: AutomationListRow) => Repo | undefined
  worktreeForRow?: (row: AutomationListRow, repo: Repo | undefined) => Worktree | undefined
  projectHostSetups: readonly ProjectHostSetup[]
  sshConnectionStates: ReadonlyMap<string, Pick<SshConnectionState, 'status'>>
  sshStateByEnvironment?: ReadonlyMap<string, RuntimeEnvironmentSshBucket>
  runtimeStatusByEnvironmentId: ReadonlyMap<string, RuntimeEnvironmentStatus>
  hostTargetFor: (row: AutomationListRow) => AutomationHostTarget | null
  hostLabelById?: ReadonlyMap<string, string>
  isActionEnabled?: (row: AutomationListRow, action: AutomationRowAction) => boolean
  needsMigration?: (row: AutomationListRow) => boolean
  /** The list spans more than one host. */
  showHost?: boolean
  onSelect: (rowKey: string) => void
  onRunNow: (row: AutomationListRow) => void
  onEdit: (row: AutomationListRow) => void
  onToggle: (row: AutomationListRow) => void
  onSetEnabled: (rows: readonly AutomationListRow[], enabled: boolean) => void
  onDeleteBatch: (rows: readonly AutomationListRow[]) => void
  /** The row is one of several selected. */
  inBatch: boolean
  /** Set on the row whose menu acts on the whole selection. */
  batchRows: readonly AutomationListRow[] | null
  stillOffered: (
    rows: readonly AutomationListRow[],
    action: AutomationRowAction
  ) => readonly AutomationListRow[]
  /** True when the click only changed the selection. */
  onSelectionGesture: (
    event: Pick<React.MouseEvent, 'metaKey' | 'ctrlKey' | 'shiftKey'>,
    row: AutomationListRow
  ) => boolean
  onOpenMenu: (row: AutomationListRow) => void
  onMenuOpenChange: (row: AutomationListRow, open: boolean) => void
  onClearSelection: () => void
  onDelete: (row: AutomationListRow) => void
  onReviewSetup?: (row: AutomationListRow, content: SetupTrustMismatch) => void
}

const EMPTY_HOST_LABELS: ReadonlyMap<string, string> = new Map()

export const AutomationListLocalRow = React.memo(function AutomationListLocalRow({
  capturedOwners,
  row,
  isSelected,
  lastRunByAutomationId,
  relativeNow,
  repoMap,
  worktreeMap,
  repoForRow,
  worktreeForRow,
  projectHostSetups,
  sshConnectionStates,
  sshStateByEnvironment,
  runtimeStatusByEnvironmentId,
  hostTargetFor,
  hostLabelById = EMPTY_HOST_LABELS,
  isActionEnabled,
  needsMigration,
  showHost = false,
  onSelect,
  onRunNow,
  onEdit,
  onToggle,
  onSetEnabled,
  onDeleteBatch,
  inBatch,
  batchRows,
  stillOffered,
  onSelectionGesture,
  onOpenMenu,
  onMenuOpenChange,
  onClearSelection,
  onDelete,
  onReviewSetup
}: AutomationListLocalRowProps): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const allows = (row: AutomationListRow, action: AutomationRowAction): boolean =>
    isActionEnabled?.(row, action) ?? true
  const { automation } = row
  const bots = useBots()
  const repos = useAppStoreKey('repos')
  const automationRepo = repoForRow
    ? repoForRow(row)
    : repoMap.get(getAutomationRunRepoId(automation))
  const automationWorktree = automation.workspaceId
    ? worktreeForRow
      ? worktreeForRow(row, automationRepo)
      : worktreeMap.get(automation.workspaceId)
    : null
  const automationRunAvailability = getAutomationTargetAvailability(
    {
      automation,
      capturedOwner: capturedAutomationOwner(capturedOwners, row.key),
      repo: automationRepo,
      workspace: automationWorktree,
      projectHostSetups,
      sshConnectionStates,
      sshStateByEnvironment,
      runtimeStatusByEnvironmentId,
      automationHostTarget: hostTargetFor(row)
    },
    t
  )
  const projectLabel = automation.bot
    ? automationTargetLabel(automation, automationRepo, bots)
    : (automationProjectName(automation, automationRepo, repos, !!needsMigration?.(row)) ??
      t('auto.components.automations.AutomationsPage.13118faadf', 'Unknown project'))
  const scheduleLabel = automationCadenceLabel(automation, t, intlLocale)
  const nextRun = automationNextRunDisplay(automation, relativeNow, t, intlLocale, row.pausedBot)
  const nextRunTitle = nextRun.scheduledAt
    ? formatAutomationDateTime(nextRun.scheduledAt, t, intlLocale)
    : undefined
  const movedToDistro = useAppStoreKey(
    'wslMovedProjects',
    (wslMovedProjects) => wslMovedProjectForAutomation(wslMovedProjects, automation)?.distro ?? null
  )
  const agentsVersion = useHostStructuredAgentsVersion()
  const rowExecutionHostId = automationRowExecutionHostId(row)
  const onChatAgent = runsOnChatAgent(automation)
  const agentLabel = recomputeOn([agentsVersion], () =>
    automationAgentLabel(automation, rowExecutionHostId)
  )
  const hostLabel = automationRowHostLabel(row, automationRepo, hostLabelById)
  const agentTooltipLabel = `${agentLabel} · ${hostLabel} · ${formatAutomationUsageSummary(row.usageSummary ?? undefined, t, intlLocale)}`
  const canRunNow = automationRunAvailability.canRunNow && allows(row, 'run')
  const lastRun = lastRunByAutomationId.get(automation.id)
  // Use the projected newest retained run when history is absent; the list does not download history.
  const lastRunSnapshot = lastRun
    ? getLocalAutomationLastRunSnapshot(automation, lastRun, t)
    : getAutomationRowLastRunSnapshot(row, t)

  const setupReview = pendingAutomationSetupReviewFromSummary(automation, row.usageSummary)
  const reviewContent = onReviewSetup && allows(row, 'save') ? setupReview?.content : null
  const reviewSetupLabel = t('automations.setupTrust.reviewAction', 'Review setup')

  const copyUrl = automationWebhookUrlCopy(automation, bots)
  const copyUrlLabel = t('bots.webhooks.copyUrl', 'Copy URL')

  const dropdownRunItem = (
    <DropdownMenuItem
      disabled={!canRunNow}
      onSelect={() => {
        if (canRunNow) {
          onRunNow(row)
        }
      }}
    >
      <Play className="size-3.5" />
      <span className="min-w-0 truncate">
        {automationRunAvailability.canRunNow
          ? t('auto.components.automations.AutomationsPage.2faecab10b', 'Run Now')
          : automationRunAvailability.message}
      </span>
    </DropdownMenuItem>
  )

  const actionItems = (
    <>
      <MenuRunItem
        disabled={!canRunNow}
        disabledReason={
          automationRunAvailability.canRunNow ? undefined : automationRunAvailability.message
        }
        label={
          automationRunAvailability.canRunNow
            ? t('auto.components.automations.AutomationsPage.2faecab10b', 'Run Now')
            : automationRunAvailability.message
        }
        onSelect={() => onRunNow(row)}
      />
      <MenuItem
        disabled={!allows(row, 'edit')}
        icon={<Pencil className="size-3.5" />}
        label={t('auto.components.automations.AutomationsPage.f4612e3f78', 'Edit')}
        onSelect={() => onEdit(row)}
      />
      {copyUrl ? (
        <MenuItem icon={<Link className="size-3.5" />} label={copyUrlLabel} onSelect={copyUrl} />
      ) : null}
      <MenuItem
        disabled={!allows(row, 'toggle')}
        icon={automation.enabled ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
        label={
          automation.enabled
            ? t('auto.components.automations.AutomationsPage.b457436d6a', 'Pause')
            : t('auto.components.automations.AutomationsPage.376631ef2b', 'Resume')
        }
        onSelect={() => onToggle(row)}
      />
      {reviewContent ? (
        <MenuItem
          icon={<ShieldCheck className="size-3.5" />}
          label={reviewSetupLabel}
          onSelect={() => onReviewSetup?.(row, reviewContent)}
        />
      ) : null}
      <MenuSeparator />
      <MenuItem
        disabled={!allows(row, 'delete')}
        icon={<Trash2 className="size-3.5" />}
        label={t('auto.components.automations.AutomationsPage.15e0bfb13b', 'Delete')}
        variant="destructive"
        onSelect={() => onDelete(row)}
      />
    </>
  )

  return (
    <ContextMenu onOpenChange={(open) => onMenuOpenChange(row, open)}>
      <ContextMenuTrigger asChild>
        <div
          role="button"
          tabIndex={0}
          data-automation-row-id={row.key}
          data-current={isSelected ? 'true' : undefined}
          aria-label={`${automation.name}, ${scheduleLabel}`}
          onClick={(event) => {
            // React bubbles portaled menu clicks through this row; ignore them to avoid opening detail.
            if (isPortaledRowMenuClick(event)) {
              return
            }
            if (!onSelectionGesture(event, row)) {
              onSelect(row.key)
            }
          }}
          onContextMenuCapture={() => onOpenMenu(row)}
          onKeyDown={(event) => {
            if (!isRowActivationKey(event)) {
              return
            }
            event.preventDefault()
            if (!onSelectionGesture(event, row)) {
              onSelect(row.key)
            }
          }}
          className={cn(
            automationsTableGridClass(showHost),
            LIST_TABLE_ROW_CLASS,
            'select-none',
            isSelected && LIST_TABLE_ROW_SELECTED_CLASS
          )}
        >
          <span className={cn(LIST_TABLE_STICKY_ROW_CELL_CLASS, 'gap-2.5')}>
            <Tooltip>
              <TooltipTrigger asChild>
                <span className="flex shrink-0 items-center" aria-label={agentTooltipLabel}>
                  {onChatAgent ? (
                    <MessageSquare className="size-4 text-muted-foreground" aria-hidden />
                  ) : (
                    <AgentIcon
                      agent={automation.agentId}
                      executionHostId={rowExecutionHostId}
                      size={16}
                    />
                  )}
                </span>
              </TooltipTrigger>
              <TooltipContent side="top" sideOffset={4}>
                {agentTooltipLabel}
              </TooltipContent>
            </Tooltip>
            <span className="flex min-w-0 flex-col">
              <span className="flex min-w-0 items-center">
                <span className="min-w-0 truncate font-medium">{automation.name}</span>
                <AutomationWontFireMark automation={automation} bots={bots} />
              </span>
              <span
                className="min-w-0 truncate text-xs text-muted-foreground"
                title={scheduleLabel}
              >
                {scheduleLabel}
              </span>
            </span>
          </span>
          <span className="min-w-0 truncate text-muted-foreground" title={projectLabel}>
            {projectLabel}
          </span>
          {showHost ? (
            <span className="min-w-0 truncate text-muted-foreground" title={hostLabel}>
              {hostLabel}
            </span>
          ) : null}
          <AutomationListNextRunCell
            enabled={automation.enabled && !row.pausedBot}
            nextRunLabel={nextRun.label}
            nextRunTitle={nextRunTitle}
            movedToDistro={movedToDistro}
            needsMigration={needsMigration?.(row)}
            setupSkipped={Boolean(setupReview)}
          />
          <AutomationListLastRunCell snapshot={lastRunSnapshot} now={relativeNow} />
          {inBatch ? (
            <AutomationBatchActionsButton />
          ) : (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <AutomationRowActionsButton
                  onPointerEnter={preloadAutomationsEditorDialog}
                  onFocus={preloadAutomationsEditorDialog}
                />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-48">
                {automationRunAvailability.canRunNow ? (
                  dropdownRunItem
                ) : (
                  <div title={automationRunAvailability.message}>{dropdownRunItem}</div>
                )}
                <DropdownMenuItem disabled={!allows(row, 'edit')} onSelect={() => onEdit(row)}>
                  <Pencil className="size-3.5" />
                  {t('auto.components.automations.AutomationsPage.f4612e3f78', 'Edit')}
                </DropdownMenuItem>
                {copyUrl ? (
                  <DropdownMenuItem onSelect={copyUrl}>
                    <Link className="size-3.5" />
                    {copyUrlLabel}
                  </DropdownMenuItem>
                ) : null}
                <DropdownMenuItem disabled={!allows(row, 'toggle')} onSelect={() => onToggle(row)}>
                  {automation.enabled ? (
                    <Pause className="size-3.5" />
                  ) : (
                    <Play className="size-3.5" />
                  )}
                  {automation.enabled
                    ? t('auto.components.automations.AutomationsPage.b457436d6a', 'Pause')
                    : t('auto.components.automations.AutomationsPage.376631ef2b', 'Resume')}
                </DropdownMenuItem>
                {reviewContent ? (
                  <DropdownMenuItem onSelect={() => onReviewSetup?.(row, reviewContent)}>
                    <ShieldCheck className="size-3.5" />
                    {reviewSetupLabel}
                  </DropdownMenuItem>
                ) : null}
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  variant="destructive"
                  disabled={!allows(row, 'delete')}
                  onSelect={() => onDelete(row)}
                >
                  <Trash2 className="size-3.5" />
                  {t('auto.components.automations.AutomationsPage.15e0bfb13b', 'Delete')}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </ContextMenuTrigger>
      {batchRows ? (
        <AutomationBatchContextMenuContent
          rows={batchRows}
          allows={allows}
          onSetEnabled={onSetEnabled}
          onDelete={onDeleteBatch}
          stillOffered={stillOffered}
          onClearSelection={onClearSelection}
        />
      ) : (
        <ContextMenuContent className="w-48">{actionItems}</ContextMenuContent>
      )}
    </ContextMenu>
  )
})
