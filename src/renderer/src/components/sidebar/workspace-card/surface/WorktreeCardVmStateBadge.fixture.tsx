import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { ExecutionHostVmState } from '../../../../../../shared/execution-host/execution-host-health'
import {
  getVmStateLabel,
  VmStateTooltipBody,
  WorktreeCardVmStateBadge
} from './WorktreeCardVmStateBadge'

const states: ExecutionHostVmState[] = [
  'provisioning',
  'suspended',
  'waking',
  'resume_failed',
  'provision_failed'
]

export const allStates = defineFixture({
  width: 260,
  render: () => (
    <div className="flex flex-col gap-1 bg-sidebar p-2 text-[12px] text-foreground">
      {states.map((state) => (
        <div key={state} className="flex h-7 items-center gap-2 rounded-md px-1">
          <WorktreeCardVmStateBadge state={state} />
          <span className={state === 'suspended' ? 'text-muted-foreground' : ''}>
            {getVmStateLabel(state)}
          </span>
        </div>
      ))}
    </div>
  )
})

/** Tooltip copy per state; Resume failed carries its catalogued reason. */
export const tooltipBodies = defineFixture({
  width: 260,
  render: () => (
    <div className="flex flex-col gap-2 bg-sidebar p-2 text-[12px] text-foreground">
      {states.map((state) => (
        <div key={state} className="max-w-[220px] rounded-md border bg-popover px-3 py-1.5 text-xs">
          <VmStateTooltipBody
            state={state}
            failure={
              state === 'resume_failed'
                ? {
                    error: 'Resume exited with code 3.',
                    errorCode: 'resumeExited',
                    errorParams: { exitCode: 3 }
                  }
                : state === 'provision_failed'
                  ? {
                      error: 'Provisioning was interrupted.',
                      errorCode: 'provisionInterrupted'
                    }
                  : null
            }
          />
        </div>
      ))}
    </div>
  )
})

/** An uncatalogued provider error is shown verbatim; it must wrap inside the 220px tooltip. */
export const uncataloguedFailure = defineFixture({
  width: 260,
  render: () => (
    <div className="max-w-[220px] rounded-md border bg-popover px-3 py-1.5 text-xs">
      <VmStateTooltipBody
        state="provision_failed"
        failure={{
          error:
            'provider rejected the request: https://api.example-vm-provider.dev/v1/recipes/0e97274d8e7b6c5a4f3e2d1c0b9a8f7e6d5c4b3a/provision'
        }}
      />
    </div>
  ),
  interact: async (frame) => {
    const line = frame.querySelector<HTMLElement>('.text-destructive')
    if (!line || line.scrollWidth > line.clientWidth + 1) {
      throw new Error('An uncatalogued VM error must wrap inside the tooltip')
    }
  }
})
