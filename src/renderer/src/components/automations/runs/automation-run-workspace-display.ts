import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import type { Worktree } from '#shared/worktree/types'

type AutomationRunDisplayWorktree = Pick<Worktree, 'displayName'>

const pairedOwnerWorkspaceByLabel = new Map<string, AutomationRunDisplayWorktree>()

/** The worktree a run's table row shows, including one only its paired owner can open yet. */
export function getAutomationRunDisplayWorktree(target: {
  worktree: Worktree | null
  viewState: { canOpen: boolean; actionLabel: string }
}): AutomationRunDisplayWorktree | null {
  if (target.worktree) {
    return target.worktree
  }
  if (!target.viewState.canOpen) {
    return null
  }
  // Why cached: memoized run rows compare by identity, and a fresh object redraws them every tick.
  const label = target.viewState.actionLabel
  let shown = pairedOwnerWorkspaceByLabel.get(label)
  if (!shown) {
    shown = { displayName: label }
    pairedOwnerWorkspaceByLabel.set(label, shown)
  }
  return shown
}

type AutomationRunWorkspaceDisplay = {
  rowLabel: string
  detailLabel: string
  muted: boolean
  title?: string
}

export function getAutomationRunWorkspaceDisplay(
  {
    run,
    worktree
  }: {
    run: Pick<AutomationRun, 'workspaceId' | 'workspaceDisplayName'>
    worktree: Pick<Worktree, 'displayName'> | null
  },
  t: Translate = translate
): AutomationRunWorkspaceDisplay {
  if (!run.workspaceId) {
    return {
      rowLabel: t('auto.components.automations.runWorkspaceDisplay.notLaunched', 'Not launched'),
      detailLabel: t('auto.components.automations.runWorkspaceDisplay.notLaunched', 'Not launched'),
      muted: true
    }
  }
  if (worktree) {
    return {
      rowLabel: run.workspaceDisplayName?.trim() || worktree.displayName,
      detailLabel: run.workspaceDisplayName?.trim() || worktree.displayName,
      muted: false,
      title: run.workspaceDisplayName?.trim() || worktree.displayName
    }
  }

  // Why: one short word in the column; the title keeps which workspace it was.
  const removed = t('auto.components.automations.runWorkspaceDisplay.removed', 'Removed')
  const previousName = run.workspaceDisplayName?.trim()
  return {
    rowLabel: removed,
    detailLabel: removed,
    muted: true,
    title: previousName
      ? t('auto.components.automations.runWorkspaceDisplay.namedRemoved', '{{name}} was removed', {
          name: previousName
        })
      : undefined
  }
}

export function getAutomationRunDetailsWorkspaceName(
  {
    run,
    worktree,
    actionLabel,
    workspaceRemoved
  }: {
    run: Pick<AutomationRun, 'workspaceId' | 'workspaceDisplayName'>
    worktree: Pick<Worktree, 'displayName'> | null
    actionLabel: string | null
    workspaceRemoved: boolean
  },
  t: Translate = translate
): string | null {
  if (!run.workspaceId) {
    return null
  }
  if (!worktree && (actionLabel || !workspaceRemoved)) {
    return run.workspaceDisplayName?.trim() || actionLabel
  }
  const display = getAutomationRunWorkspaceDisplay({ run, worktree }, t)
  return display.title ?? display.detailLabel
}
