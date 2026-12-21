// @vitest-environment happy-dom

import { renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useOptInOnlyExperimentRows } from './use-opt-in-only-experiment-rows'

// Guards STA-29535 (#71193): opening Settings must not invoke bunAotRuntime.getStatus IPC.
const originalApi = window.api

afterEach(() => {
  Object.defineProperty(window, 'api', { value: originalApi, configurable: true, writable: true })
})

it('makes zero bunAotRuntime.getStatus IPC calls on Settings open', () => {
  const getStatus = vi.fn(() =>
    Promise.resolve({
      state: 'not-installed' as const,
      activeInSession: false,
      supported: true,
      downloadedBytes: 0,
      totalBytes: null,
      error: null,
      binaryPath: null,
      stalledSeconds: 0
    })
  )

  Object.defineProperty(window, 'api', {
    value: {
      app: {
        bunAotRuntime: {
          activeInSession: false,
          getStatus
        }
      }
    },
    configurable: true,
    writable: true
  })

  const off = renderHook(() =>
    useOptInOnlyExperimentRows({ experimentalAgentDashboardPopout: false }, false)
  )
  expect(off.result.current.agentDashboard).toBe(false)
  expect(getStatus).toHaveBeenCalledTimes(0)
  off.unmount()
})
