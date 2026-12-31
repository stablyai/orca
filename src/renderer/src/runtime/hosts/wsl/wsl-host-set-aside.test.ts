import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { setAsideLeftoversAndConnect } from './wsl-host-set-aside'

afterEach(() => {
  vi.unstubAllGlobals()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('says why when the host connects but its projects cannot be loaded', async () => {
  vi.stubGlobal('window', {
    api: {
      runtimeEnvironments: {
        connect: async () => {
          throw new Error('timed out')
        },
        wslHosts: { connect: async () => {} }
      }
    }
  })

  expect(await setAsideLeftoversAndConnect('wsl-ubuntu')).toBe('Remote host is not reachable')
})
