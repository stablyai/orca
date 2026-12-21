// @vitest-environment happy-dom

import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { Popover } from '@/components/ui/popover'
import { TooltipProvider } from '@/components/ui/tooltip'
import { ResourceUsageStatusTrigger } from './resource-usage-status-trigger'

afterEach(cleanup)

type TriggerProps = React.ComponentProps<typeof ResourceUsageStatusTrigger>

const BASE_PROPS: TriggerProps = {
  windowVisible: false,
  daemonUnreachable: false,
  resourceManagerAriaLabel: 'Resource Manager, 45 active terminals',
  spaceScanReady: false,
  commitToneClass: null,
  triggerSessionCount: 45,
  orphanCount: 0,
  resourceManagerTooltipLines: [{ id: 'summary', text: '45 terminals', emphasized: false }]
}

const wrap = (props: TriggerProps) => (
  <TooltipProvider>
    <Popover>
      <ResourceUsageStatusTrigger {...props} />
    </Popover>
  </TooltipProvider>
)

it('renders a single Activity icon with count and preserves pressure tone and status indicators', () => {
  const { container, rerender } = render(wrap(BASE_PROPS))
  const trigger = container.querySelector('[data-resource-manager-trigger]')!
  expect(trigger.querySelectorAll('svg')).toHaveLength(1)
  expect(trigger.querySelector('.lucide-activity')?.getAttribute('class')).toContain(
    'text-muted-foreground'
  )
  expect(trigger.querySelector('.lucide-memory-stick, .lucide-terminal')).toBeNull()
  expect(trigger.textContent).toBe('45')

  rerender(
    wrap({
      ...BASE_PROPS,
      daemonUnreachable: true,
      spaceScanReady: true,
      commitToneClass: 'text-status-warning-text',
      orphanCount: 3
    })
  )
  expect(trigger.querySelector('.lucide-activity')?.getAttribute('class')).toContain(
    'text-status-warning-text'
  )
  expect(trigger.querySelector('.lucide-triangle-alert')).not.toBeNull()
  expect(trigger.querySelector('.rounded-full.bg-primary')).not.toBeNull()
  expect(trigger.textContent).toBe('45(3)')
  expect(trigger.getAttribute('aria-label')).toBe(
    'Resource Manager, 45 active terminals, daemon unreachable'
  )
})
