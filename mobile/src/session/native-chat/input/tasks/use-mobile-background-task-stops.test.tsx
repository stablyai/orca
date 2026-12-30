import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import type { StructuredSessionBackgroundTasksView } from '#shared/agent-session/view/structured-session-background-tasks-view'
import type { MobileStructuredBackgroundTasks } from './use-mobile-structured-background-tasks'
import { useMobileBackgroundTaskStops } from './use-mobile-background-task-stops'

vi.mock('../../../../platform/haptics/haptics', () => ({ triggerSelection: vi.fn() }))

describe('useMobileBackgroundTaskStops', () => {
  it('keeps one session pending stop out of another session', async () => {
    let settle: () => void = () => {}
    const stop = vi.fn<MobileStructuredBackgroundTasks['stop']>(
      () => new Promise((resolve) => (settle = () => resolve({ status: 'rejected' })))
    )
    let latest!: ReturnType<typeof useMobileBackgroundTaskStops>
    const view: StructuredSessionBackgroundTasksView = {
      show: true,
      isMonitoring: false,
      holdsWork: false,
      tasks: [],
      settledTasks: [],
      supportsStop: true,
      offersStopAll: true,
      incomplete: false
    }
    function Probe({ sessionKey }: { sessionKey: string }): null {
      latest = useMobileBackgroundTaskStops({ sessionKey, view, stop })
      return null
    }
    let renderer!: ReturnType<typeof create>
    await act(async () => {
      renderer = create(createElement(Probe, { sessionKey: 'a' }))
    })
    await act(async () => latest.onStop())
    expect(latest.stopping.all).toBe(true)

    await act(async () => renderer.update(createElement(Probe, { sessionKey: 'b' })))
    expect(latest.stopping.all).toBe(false)
    await act(async () => latest.onStop())
    expect(stop).toHaveBeenCalledTimes(2)

    await act(async () => renderer.update(createElement(Probe, { sessionKey: 'a' })))
    expect(latest.stopping.all).toBe(true)
    await act(async () => settle())
  })
})
