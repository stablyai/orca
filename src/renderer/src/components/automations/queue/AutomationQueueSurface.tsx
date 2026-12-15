import React, { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { activateAndRevealWorktreeWithOutcome } from '@/lib/workspace/activation/worktree-activation'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { ownerKey } from '../../../../../shared/automations/ownership/automation-owner-key'
import { getAutomationHostTargetKey } from '../hosts/automation-host-client'
import { formatUiAutomationSchedule } from '../details/automation-schedule-label'
import type { AutomationsPageController } from '../use-automations-page-controller'
import type { AutomationQueueHost } from './automation-queue-client'
import { useAutomationsListChrome } from '../use-automations-list-chrome'
import { AutomationQueueView } from './AutomationQueueView'
import { useAutomationQueue } from './use-automation-queue'

/** Routes every queue call to the host that owns the chosen automation, never the focused one. */
export function AutomationQueueSurface({
  controller
}: {
  controller: AutomationsPageController
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const { list, destination, local, managementActions, editorActions } = controller
  const { tabs, header } = useAutomationsListChrome(controller)
  const rows = list.visibleRows
  const [chosenKey, setChosenKey] = useState<string | null>(null)
  const row =
    rows.find((entry) => entry.key === chosenKey) ??
    rows.find((entry) => entry.key === list.selectedRow?.key) ??
    rows[0] ??
    null
  const host = useMemo<AutomationQueueHost | null>(
    () =>
      row
        ? {
            target: destination.automationHostTargetFor(row) ?? { kind: 'local' },
            authority: destination.automationAuthorityForRow(row)
          }
        : null,
    [destination, row]
  )
  const hostKey = host
    ? `${getAutomationHostTargetKey(host.target)}|${ownerKey({ authority: host.authority, selector: { kind: 'self' } })}`
    : ''
  const queue = useAutomationQueue({
    enabled: true,
    automationId: row?.automation.id ?? null,
    host,
    hostKey
  })
  const [parallelPending, setParallelPending] = useState(false)

  const openWorkspace = (worktreeId: string): void => {
    const target = host?.target
    const outcome = activateAndRevealWorktreeWithOutcome(
      worktreeId,
      target?.kind === 'environment'
        ? { executionHostId: toRuntimeExecutionHostId(target.environmentId) }
        : undefined
    )
    if ('refused' in outcome) {
      toast.error(
        t('automations.queue.workspaceMissing', 'This workspace is not open on this device.')
      )
    }
  }

  return (
    <>
      {header()}
      {tabs('queue')}
      <AutomationQueueView
        choices={rows.map((entry) => ({ key: entry.key, name: entry.automation.name }))}
        selectedKey={row?.key ?? null}
        onSelect={setChosenKey}
        automation={
          row
            ? {
                name: row.automation.name,
                hostLabel: row.hostLabel || null,
                scheduleLabel: formatUiAutomationSchedule(row.automation.rrule, t, intlLocale)
              }
            : null
        }
        status={queue.status}
        loading={queue.loading}
        error={queue.error}
        now={local.relativeNow}
        parallelPending={parallelPending}
        onParallelChange={(next) => {
          if (!row) {
            return
          }
          setParallelPending(true)
          void managementActions.updateAutomationRow(row, { maxParallelRuns: next }).finally(() => {
            setParallelPending(false)
            queue.refresh()
          })
        }}
        onEditAutomation={() => {
          if (row) {
            editorActions.openEditDialog(row)
          }
        }}
        onOpenWorkspace={openWorkspace}
        actions={queue}
      />
    </>
  )
}
