import React, { useMemo, useState } from 'react'
import { AlertTriangle, ShieldAlert } from 'lucide-react'
import {
  validateChartAgainstWorkspaceKind,
  validateChartBlueprint
} from '../../../../../shared/orchestration/charts/chart-graph-validation'
import type { OrchestrationChartBlueprint } from '../../../../../shared/orchestration/charts/chart-schema'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'
import type { ActiveChartWorkspaceContext } from './chart-rpc-client'

type StartTeamConfirmDialogProps = {
  open: boolean
  blueprint: OrchestrationChartBlueprint
  workspace: ActiveChartWorkspaceContext | null
  onOpenChange: (open: boolean) => void
  onConfirmStart: (objective: string) => void
}

export function StartTeamConfirmDialog({
  open,
  blueprint,
  workspace,
  onOpenChange,
  onConfirmStart
}: StartTeamConfirmDialogProps): React.JSX.Element {
  const t = useTranslate()
  const [objective, setObjective] = useState(blueprint.name)

  const structuralValidation = useMemo(
    () => validateChartBlueprint(blueprint, { requireRunnable: true }),
    [blueprint]
  )
  const workspaceErrors = useMemo(
    () =>
      workspace
        ? validateChartAgainstWorkspaceKind(blueprint, { isGitRepo: workspace.isGitRepo })
        : [],
    [blueprint, workspace]
  )
  const blockingIssues = [...structuralValidation.errors, ...workspaceErrors]
  const canLaunch = Boolean(workspace) && blockingIssues.length === 0

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!canLaunch) {
      return
    }
    onConfirmStart(objective.trim() || blueprint.name)
    onOpenChange(false)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent surface="security" scrollable size="list">
        <DialogHeader>
          <DialogTitle>
            <span className="inline-flex items-center gap-2">
              <ShieldAlert className="size-4" />
              {t('orchestrationCharts.start.title', 'Start agent team')}
            </span>
          </DialogTitle>
          <DialogDescription>
            {t(
              'orchestrationCharts.start.description',
              'Review every agent, workspace isolation mode, and execution host before launching processes.'
            )}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="start-team-objective">
              {t('orchestrationCharts.start.objectiveLabel', 'Run objective')}
            </Label>
            <Input
              id="start-team-objective"
              value={objective}
              onChange={(e) => setObjective(e.target.value)}
              placeholder={blueprint.name}
            />
          </div>

          <div className="rounded-md border border-border bg-muted/30 px-3 py-2 text-xs">
            {workspace ? (
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-foreground">{workspace.label}</span>
                <Badge variant="outline">
                  {workspace.isGitRepo
                    ? t('orchestrationCharts.workspace.gitRepo', 'Git repository')
                    : t('orchestrationCharts.workspace.folder', 'Folder workspace')}
                </Badge>
              </div>
            ) : (
              <span className="text-destructive">
                {t('orchestrationCharts.start.noWorkspace', 'Open or select a workspace first.')}
              </span>
            )}
          </div>

          <div className="scrollbar-sleek max-h-56 space-y-1.5 overflow-y-auto rounded-md border border-border p-2">
            {blueprint.seats.map((seat) => (
              <div
                key={seat.id}
                className="flex items-center justify-between gap-2 rounded px-2 py-1.5 text-xs odd:bg-muted/25"
              >
                <div className="min-w-0">
                  <div className="truncate font-medium text-foreground">{seat.role}</div>
                  <div className="font-mono text-2xs text-muted-foreground">
                    {seat.agentId}
                    {seat.model ? ` · ${seat.model}` : ''}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <Badge variant="compactSubtle">{seat.workspaceMode}</Badge>
                  <Badge variant="hostContext">
                    {seat.hostEnvironmentId ??
                      t('orchestrationCharts.inspector.localShort', 'local')}
                  </Badge>
                </div>
              </div>
            ))}
          </div>

          {blockingIssues.length > 0 ? (
            <div className="space-y-1 rounded-md border border-destructive/50 bg-destructive/5 p-2.5 text-xs text-destructive">
              {blockingIssues.map((issue) => (
                <div
                  key={`${issue.code}:${issue.seatId ?? ''}:${issue.edgeId ?? ''}:${issue.message}`}
                  className="flex items-start gap-1.5"
                >
                  <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                  <span>{issue.message}</span>
                </div>
              ))}
            </div>
          ) : null}

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              {t('components.ui.dialog.cancel', 'Cancel')}
            </Button>
            <Button type="submit" disabled={!canLaunch}>
              {t('orchestrationCharts.start.confirm', 'Start {{count}} seats', {
                count: blueprint.seats.length
              })}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
