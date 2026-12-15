import React, { useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import type {
  AutomationQueueFlow,
  AutomationQueueStatus
} from '../../../../../shared/automations/queue/automation-queue-types'
import { AutomationQueueAddItemPopover } from './AutomationQueueAddItemPopover'
import { AutomationQueueFlowSheet } from './AutomationQueueFlowSheet'
import { AutomationQueueFinished, AutomationQueueUpNext } from './AutomationQueueLists'
import { AutomationQueueRunning } from './AutomationQueueRunning'
import { AutomationQueueSourceCard } from './AutomationQueueSourceCard'
import type { AutomationQueueActions } from './use-automation-queue'

export type AutomationQueueChoice = { key: string; name: string }

export type AutomationQueueViewProps = {
  choices: AutomationQueueChoice[]
  selectedKey: string | null
  onSelect: (key: string) => void
  automation: { name: string; hostLabel: string | null; scheduleLabel: string } | null
  status: AutomationQueueStatus | null
  loading: boolean
  error: string | null
  now: number
  parallelPending: boolean
  onParallelChange: (next: number) => void
  onEditAutomation: () => void
  onOpenWorkspace: (worktreeId: string) => void
  actions: AutomationQueueActions
}

export function AutomationQueueView(props: AutomationQueueViewProps): React.JSX.Element {
  const t = useTranslate()
  const { status, actions, now } = props
  const [openFlowId, setOpenFlowId] = useState<string | null>(null)
  const openFlow: AutomationQueueFlow | null =
    (status && [...status.running, ...status.finished].find((flow) => flow.id === openFlowId)) ??
    null
  const limit = status?.maxParallelRuns ?? null
  const freeSlots = status && limit !== null ? Math.max(0, limit - status.running.length) : 0
  const nextLabels = status?.items.slice(0, freeSlots).map((item) => item.label) ?? []

  return (
    <div className="scrollbar-sleek flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-3 pb-6 md:px-5">
      <div className="flex items-center gap-2">
        <Select
          value={props.selectedKey ?? undefined}
          onValueChange={props.onSelect}
          disabled={props.choices.length === 0}
        >
          <SelectTrigger
            size="sm"
            className="w-72 max-w-full"
            aria-label={t('automations.queue.chooseAutomation', 'Automation')}
          >
            <SelectValue placeholder={t('automations.queue.chooseAutomation', 'Automation')} />
          </SelectTrigger>
          <SelectContent>
            {props.choices.map((choice) => (
              <SelectItem key={choice.key} value={choice.key}>
                {choice.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={t('automations.queue.refresh', 'Refresh queue')}
          onClick={actions.refresh}
        >
          <RefreshCw />
        </Button>
      </div>
      {props.choices.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {t('automations.queue.noAutomations', 'Create an automation to give it a work queue.')}
        </p>
      ) : props.error && !status ? (
        <p role="alert" className="text-sm text-destructive">
          {props.error}
        </p>
      ) : !status || !props.automation ? (
        <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <LoadingSpinner className="size-4" />
          {t('automations.queue.loading', 'Loading queue…')}
        </div>
      ) : (
        <>
          <AutomationQueueSourceCard
            name={props.automation.name}
            hostLabel={props.automation.hostLabel}
            scheduleLabel={props.automation.scheduleLabel}
            parallel={limit}
            parallelPending={props.parallelPending}
            onParallelChange={props.onParallelChange}
            nextRunAt={status.nextRunAt}
            nextLabels={nextLabels}
            waitingOn={freeSlots === 0 ? (status.running[0]?.label ?? null) : null}
            onEditAutomation={props.onEditAutomation}
          />
          <AutomationQueueRunning
            running={status.running}
            limit={limit}
            upNext={status.items}
            now={now}
            onViewFlow={(flow) => setOpenFlowId(flow.id)}
            onOpenWorkspace={props.onOpenWorkspace}
          />
          <AutomationQueueUpNext
            items={status.items}
            addControl={<AutomationQueueAddItemPopover onAdd={actions.add} />}
            onMove={actions.move}
            onRemove={actions.remove}
          />
          <AutomationQueueFinished
            flows={status.finished}
            onViewFlow={(flow) => setOpenFlowId(flow.id)}
          />
        </>
      )}
      <AutomationQueueFlowSheet
        flow={openFlow}
        now={now}
        onOpenChange={(open) => {
          if (!open) {
            setOpenFlowId(null)
          }
        }}
        onOpenWorkspace={props.onOpenWorkspace}
        onStopFlow={actions.stopFlow}
      />
    </div>
  )
}
