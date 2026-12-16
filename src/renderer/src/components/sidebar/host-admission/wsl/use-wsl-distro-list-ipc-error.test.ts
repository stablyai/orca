// @vitest-environment happy-dom
import { cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useWslDistroList } from './use-wsl-distro-list'

it('shows the WSL distro read failure without the Electron IPC wrapper', async () => {
  vi.stubGlobal('api', {
    runtimeEnvironments: {
      wslHosts: {
        listDistros: vi.fn(async () => {
          throw new Error(
            "Error invoking remote method 'wslHosts:listDistros': Error: WSL is not available on this system"
          )
        })
      }
    }
  })

  const { result } = renderHook(() => useWslDistroList(true))

  await waitFor(() => expect(result.current.error).toBe('WSL is not available on this system'))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})
