// @vitest-environment happy-dom

import { renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'
import { getOptInOnlyExperimentVisibility } from './experimental-search'
import { useOptInOnlyExperimentRows } from './use-opt-in-only-experiment-rows'

type Props = { dashboard: boolean; unlocked: boolean }

function visit(initial: Props) {
  return renderHook(
    ({ dashboard, unlocked }: Props) =>
      useOptInOnlyExperimentRows(
        {
          experimentalAgentDashboardPopout: dashboard
        },
        unlocked
      ),
    { initialProps: initial }
  )
}

it('keeps a switched-off row for the rest of the Settings visit, then drops it next visit', () => {
  const first = visit({ dashboard: true, unlocked: false })
  expect(first.result.current).toEqual({ agentDashboard: true })

  first.rerender({ dashboard: false, unlocked: false })
  expect(first.result.current.agentDashboard).toBe(true)
  first.unmount()

  const next = visit({ dashboard: false, unlocked: false })
  expect(next.result.current).toEqual({ agentDashboard: false })
})

it('keeps the dashboard row after opt-out once it has ever been enabled', () => {
  expect(
    getOptInOnlyExperimentVisibility({
      experimentalAgentDashboardPopout: false,
      experimentalAgentDashboardEverEnabled: true
    })
  ).toEqual({ agentDashboard: true })
})

it('latches a row turned on mid-visit, so re-locking hidden experiments does not strand it', () => {
  const settings = visit({ dashboard: false, unlocked: true })
  expect(settings.result.current).toEqual({ agentDashboard: true })

  settings.rerender({ dashboard: true, unlocked: true })
  settings.rerender({ dashboard: false, unlocked: false })
  expect(settings.result.current).toEqual({ agentDashboard: true })

  const untouched = visit({ dashboard: false, unlocked: true })
  expect(untouched.result.current).toEqual({ agentDashboard: true })
  untouched.rerender({ dashboard: false, unlocked: false })
  expect(untouched.result.current).toEqual({ agentDashboard: false })
})
