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
    useOptInOnlyExperimentRows({ experimentalBunAotRuntime: false }, false)
  )
  expect(off.result.current.bunAotRuntime).toBe(false)
  expect(getStatus).toHaveBeenCalledTimes(0)
  off.unmount()

  Object.defineProperty(window, 'api', {
    value: {
      app: {
        bunAotRuntime: {
          activeInSession: true,
          getStatus
        }
      }
    },
    configurable: true,
    writable: true
  })

  const activeInSession = renderHook(() =>
    useOptInOnlyExperimentRows({ experimentalBunAotRuntime: false }, false)
  )
  expect(activeInSession.result.current.bunAotRuntime).toBe(true)
  expect(getStatus).toHaveBeenCalledTimes(0)
  activeInSession.unmount()
})
