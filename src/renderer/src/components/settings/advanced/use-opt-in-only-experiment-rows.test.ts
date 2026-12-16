// @vitest-environment happy-dom

import { renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'
import { getOptInOnlyExperimentVisibility } from './experimental-search'
import { useOptInOnlyExperimentRows } from './use-opt-in-only-experiment-rows'

type Props = { dashboard: boolean; unlocked: boolean; bunAot?: boolean }

function visit(initial: Props) {
  return renderHook(
    ({ dashboard, unlocked, bunAot }: Props) =>
      useOptInOnlyExperimentRows(
        {
          experimentalAgentDashboardPopout: dashboard,
          experimentalBunAotRuntime: bunAot
        },
        unlocked
      ),
    { initialProps: initial }
  )
}

it('keeps a switched-off row for the rest of the Settings visit, then drops it next visit', () => {
  const first = visit({ dashboard: true, unlocked: false })
  expect(first.result.current.agentDashboard).toBe(true)

  first.rerender({ dashboard: false, unlocked: false })
  expect(first.result.current.agentDashboard).toBe(true)
  first.unmount()

  const next = visit({ dashboard: false, unlocked: false })
  expect(next.result.current.agentDashboard).toBe(false)
})

it('keeps the dashboard row after opt-out once it has ever been enabled', () => {
  expect(
    getOptInOnlyExperimentVisibility({
      experimentalAgentDashboardPopout: false,
      experimentalAgentDashboardEverEnabled: true
    }).agentDashboard
  ).toBe(true)
})

it('latches a row turned on mid-visit, so re-locking hidden experiments does not strand it', () => {
  const settings = visit({ dashboard: false, unlocked: true })
  expect(settings.result.current.agentDashboard).toBe(true)

  settings.rerender({ dashboard: true, unlocked: true })
  settings.rerender({ dashboard: false, unlocked: false })
  expect(settings.result.current.agentDashboard).toBe(true)

  const untouched = visit({ dashboard: false, unlocked: true })
  expect(untouched.result.current.agentDashboard).toBe(true)
  untouched.rerender({ dashboard: false, unlocked: false })
  expect(untouched.result.current.agentDashboard).toBe(false)
})

it('offers the Bun AOT row only to people who already have it on, even when unlocked', () => {
  const off = visit({ dashboard: false, unlocked: true, bunAot: false })
  expect(off.result.current.bunAotRuntime).toBe(false)

  const on = visit({ dashboard: false, unlocked: false, bunAot: true })
  on.rerender({ dashboard: false, unlocked: false, bunAot: false })
  expect(on.result.current.bunAotRuntime).toBe(true)
  on.unmount()

  const next = visit({ dashboard: false, unlocked: false, bunAot: false })
  expect(next.result.current.bunAotRuntime).toBe(false)
})
