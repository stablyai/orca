// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useRefreshOnHostContact } from './use-refresh-on-host-contact'

let onRunning: ((distro: string) => void) | null = null

beforeEach(() => {
  vi.stubGlobal('api', {
    preflight: {
      onWslDistroRunning: (listener: (distro: string) => void) => {
        onRunning = listener
        return () => {
          onRunning = null
        }
      }
    }
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  onRunning = null
})

it('re-reads a local status once a WSL distro that refused it runs, however it started', () => {
  const refreshNow = vi.fn()
  const hook = renderHook(() =>
    useRefreshOnHostContact('local', { current: { refreshNow } }, { current: true })
  )

  onRunning?.('orca-qa-f4')
  expect(refreshNow).toHaveBeenCalledTimes(1)

  hook.unmount()
  expect(onRunning).toBeNull()
})
