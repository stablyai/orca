import React from 'react'
import { Sparkles, Trash2 } from 'lucide-react'
import { AgentLaunchPicker } from '@/components/agent/AgentLaunchPicker'
import { useAgentMenuObservation } from '@/components/agent/launch-menu/use-new-tab-agent-menu-rows'
import { isTuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent-config'
import type {
  ChartSeat,
  ChartSeatAgent,
  OrchestrationChartBlueprint
} from '../../../../../shared/orchestration/charts/chart-schema'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import type { ActiveChartWorkspaceContext } from './chart-rpc-client'

const LOCAL_HOST_VALUE = '__local__'

function isWorkspaceMode(value: string): value is ChartSeat['workspaceMode'] {
  return (
    value === 'current' ||
    value === 'existing' ||
    value === 'new-child' ||
    value === 'new-top-level'
  )
}

function toChartSeatAgent(value: string): ChartSeatAgent {
  if (value === 'auto' || isTuiAgent(value)) {
    return value
  }
  return 'auto'
}

type ChartSeatInspectorFormProps = {
  blueprint: OrchestrationChartBlueprint
  seat: ChartSeat
  workspace: ActiveChartWorkspaceContext | null
  isLiveMode: boolean
  onUpdateSeat: (seatId: string, patch: Partial<ChartSeat>) => void
  onRemoveSeat: (seatId: string) => void
}

export function ChartSeatInspectorForm({
  blueprint,
  seat,
  workspace,
  isLiveMode,
  onUpdateSeat,
  onRemoveSeat
}: ChartSeatInspectorFormProps): React.JSX.Element {
  const t = useTranslate()
  const environments = useAppStore((s) => s.runtimeEnvironments)
  const isGitRepo = workspace?.isGitRepo ?? true
  const detectionTarget = seat.hostEnvironmentId
    ? { kind: 'runtime' as const, environmentId: seat.hostEnvironmentId }
    : workspace?.target.kind === 'environment'
      ? {
          kind: 'runtime' as const,
          environmentId: workspace.target.environmentId,
          worktreeId: workspace.workspaceId
        }
      : { kind: 'local' as const, worktreeId: workspace?.workspaceId }
  const observation = useAgentMenuObservation(
    {
      workspace: {
        kind: isGitRepo ? 'git-worktree' : 'folder',
        ...(workspace?.workspaceId ? { worktreeId: workspace.workspaceId } : {})
      }
    },
    !isLiveMode,
    detectionTarget
  )

  const pickedAgent = seat.agentId !== 'auto' && isTuiAgent(seat.agentId) ? seat.agentId : null
  const managerEdge = blueprint.edges.find((e) => e.target === seat.id)
  const directReports = blueprint.edges.filter((e) => e.source === seat.id)
  const folderModeInvalid =
    !isGitRepo && (seat.workspaceMode === 'new-child' || seat.workspaceMode === 'new-top-level')

  return (
    <aside className="scrollbar-sleek flex w-72 shrink-0 flex-col gap-4 overflow-y-auto border-l border-border bg-background p-3.5">
      <div className="flex items-center justify-between gap-2 border-b border-border pb-2">
        <div>
          <h2 className="text-sm font-semibold text-foreground">{seat.role}</h2>
          <p className="font-mono text-2xs text-muted-foreground">{seat.id}</p>
        </div>
        {!isLiveMode ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={t('orchestrationCharts.inspector.removeSeat', 'Remove seat')}
            onClick={() => onRemoveSeat(seat.id)}
          >
            <Trash2 className="size-3.5 text-muted-foreground" />
          </Button>
        ) : null}
      </div>

      <div className="space-y-3">
        <div className="space-y-1.5">
          <Label htmlFor="chart-seat-role">{t('orchestrationCharts.inspector.role', 'Role')}</Label>
          <Input
            id="chart-seat-role"
            disabled={isLiveMode}
            value={seat.role}
            onChange={(e) => onUpdateSeat(seat.id, { role: e.target.value })}
          />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="chart-seat-brief">
            {t('orchestrationCharts.inspector.brief', 'Brief')}
          </Label>
          <Textarea
            id="chart-seat-brief"
            rows={3}
            disabled={isLiveMode}
            value={seat.brief}
            placeholder={t(
              'orchestrationCharts.inspector.briefPlaceholder',
              'Role responsibilities and handoff expectations...'
            )}
            onChange={(e) => onUpdateSeat(seat.id, { brief: e.target.value })}
          />
        </div>

        <div className="space-y-1.5">
          <Label>{t('orchestrationCharts.inspector.agent', 'Agent')}</Label>
          <AgentLaunchPicker
            model={observation.model}
            agent={pickedAgent}
            disabled={isLiveMode}
            setupDisabled
            emptyLabel={t('orchestrationCharts.inspector.autoAgent', 'Auto (default agent)')}
            triggerLabel={seat.agentId === 'auto' ? 'Auto' : undefined}
            triggerIcon={
              seat.agentId === 'auto' ? (
                <Sparkles className="size-3.5 text-muted-foreground" />
              ) : undefined
            }
            choices={[
              {
                id: 'auto',
                label: t('orchestrationCharts.inspector.autoAgent', 'Auto (default agent)'),
                checked: seat.agentId === 'auto',
                leading: true,
                onSelect: () => onUpdateSeat(seat.id, { agentId: 'auto' })
              }
            ]}
            onPick={(agent) => onUpdateSeat(seat.id, { agentId: toChartSeatAgent(agent) })}
          />
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div className="space-y-1.5">
            <Label htmlFor="chart-seat-model">
              {t('orchestrationCharts.inspector.model', 'Model')}
            </Label>
            <Input
              id="chart-seat-model"
              disabled={isLiveMode}
              placeholder={t('orchestrationCharts.inspector.defaultPlaceholder', 'default')}
              value={seat.model ?? ''}
              onChange={(e) => onUpdateSeat(seat.id, { model: e.target.value.trim() || undefined })}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="chart-seat-effort">
              {t('orchestrationCharts.inspector.effort', 'Effort')}
            </Label>
            <Input
              id="chart-seat-effort"
              disabled={isLiveMode}
              placeholder={t('orchestrationCharts.inspector.defaultPlaceholder', 'default')}
              value={seat.effort ?? ''}
              onChange={(e) =>
                onUpdateSeat(seat.id, { effort: e.target.value.trim() || undefined })
              }
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <Label>{t('orchestrationCharts.inspector.host', 'Execution host')}</Label>
          <Select
            disabled={isLiveMode}
            value={seat.hostEnvironmentId ?? LOCAL_HOST_VALUE}
            onValueChange={(value) =>
              onUpdateSeat(seat.id, {
                hostEnvironmentId: value === LOCAL_HOST_VALUE ? undefined : value
              })
            }
          >
            <SelectTrigger className="w-full" size="sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={LOCAL_HOST_VALUE}>
                {t('orchestrationCharts.inspector.localHost', 'This computer (Local)')}
              </SelectItem>
              {environments.map((env) => (
                <SelectItem key={env.id} value={env.id}>
                  {env.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-1.5">
          <Label>{t('orchestrationCharts.inspector.workspaceMode', 'Workspace mode')}</Label>
          <Select
            disabled={isLiveMode}
            value={seat.workspaceMode}
            onValueChange={(value) => {
              if (isWorkspaceMode(value)) {
                onUpdateSeat(seat.id, { workspaceMode: value })
              }
            }}
          >
            <SelectTrigger className="w-full" size="sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="current">
                {t('orchestrationCharts.inspector.modeCurrent', 'Current workspace')}
              </SelectItem>
              <SelectItem value="existing">
                {t('orchestrationCharts.inspector.modeExisting', 'Existing workspace')}
              </SelectItem>
              <SelectItem value="new-child" disabled={!isGitRepo}>
                {t('orchestrationCharts.inspector.modeNewChild', 'New child worktree')}
              </SelectItem>
              <SelectItem value="new-top-level" disabled={!isGitRepo}>
                {t('orchestrationCharts.inspector.modeNewTop', 'New top-level worktree')}
              </SelectItem>
            </SelectContent>
          </Select>
          {(!isGitRepo || folderModeInvalid) && (
            <p className="text-2xs text-destructive">
              {t(
                'orchestrationCharts.inspector.folderGuard',
                'Folder workspaces cannot spawn git worktrees. Use "Current workspace".'
              )}
            </p>
          )}
        </div>

        {seat.workspaceMode === 'existing' ? (
          <div className="space-y-1.5">
            <Label htmlFor="chart-seat-existing-wt">
              {t('orchestrationCharts.inspector.existingWorkspaceId', 'Existing worktree ref')}
            </Label>
            <Input
              id="chart-seat-existing-wt"
              disabled={isLiveMode}
              placeholder={t(
                'orchestrationCharts.inspector.existingWorkspacePlaceholder',
                'id:<worktree-id>'
              )}
              value={seat.existingWorkspaceId ?? ''}
              onChange={(e) =>
                onUpdateSeat(seat.id, { existingWorkspaceId: e.target.value.trim() || undefined })
              }
            />
          </div>
        ) : null}

        <div className="flex items-center justify-between gap-2 pt-1">
          <div>
            <Label htmlFor="chart-seat-chain-end">
              {t('orchestrationCharts.inspector.chainEndsHere', 'Chain ends here')}
            </Label>
            <p className="text-2xs text-muted-foreground">
              {t(
                'orchestrationCharts.inspector.chainEndsHint',
                'Prevent this seat from forwarding or delegating further.'
              )}
            </p>
          </div>
          <Switch
            id="chart-seat-chain-end"
            size="compact"
            disabled={isLiveMode}
            checked={seat.chainEndsHere === true}
            onCheckedChange={(checked) =>
              onUpdateSeat(seat.id, { chainEndsHere: checked || undefined })
            }
          />
        </div>

        <div className="flex items-center justify-between gap-2">
          <Label htmlFor="chart-seat-keep-open">
            {t('orchestrationCharts.inspector.keepOpen', 'Keep terminal pane open')}
          </Label>
          <Switch
            id="chart-seat-keep-open"
            size="compact"
            disabled={isLiveMode}
            checked={seat.keepOpen === true}
            onCheckedChange={(checked) => onUpdateSeat(seat.id, { keepOpen: checked || undefined })}
          />
        </div>
      </div>

      <div className="space-y-1 border-t border-border pt-3 text-xs text-muted-foreground">
        <div>
          {blueprint.shape === 'hierarchy'
            ? t('orchestrationCharts.inspector.reportsTo', 'Reports to: {{target}}', {
                target:
                  blueprint.seats.find((s) => s.id === managerEdge?.source)?.role ??
                  t('orchestrationCharts.inspector.topLevel', 'Top level')
              })
            : t('orchestrationCharts.inspector.upstreamCount', 'Incoming: {{count}}', {
                count: blueprint.edges.filter((e) => e.target === seat.id).length
              })}
        </div>
        <div>
          {t('orchestrationCharts.inspector.downstreamCount', 'Outgoing links: {{count}}', {
            count: directReports.length
          })}
        </div>
      </div>
    </aside>
  )
}
