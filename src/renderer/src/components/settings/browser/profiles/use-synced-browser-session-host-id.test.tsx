// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { SettingsHostScope } from '../../host-scope/settings-host-scope'
import type { BrowserSessionHostOption } from './browser-session-host-selection'
import { useSyncedBrowserSessionHostId } from './use-synced-browser-session-host-id'

const LOCAL_OPTION: BrowserSessionHostOption = {
  id: 'local',
  label: 'This computer',
  kind: 'local',
  detail: 'Local'
}
const NILUX_OPTION: BrowserSessionHostOption = {
  id: 'runtime:nilux',
  label: 'nilux',
  kind: 'runtime',
  detail: 'Remote server'
}
const SSH_OPTION: BrowserSessionHostOption = {
  id: 'ssh:box',
  label: 'box',
  kind: 'ssh',
  detail: 'SSH host'
}

const NILUX_SCOPE: SettingsHostScope = {
  target: { kind: 'environment', environmentId: 'nilux' },
  available: true
}
const LOCAL_SCOPE: SettingsHostScope = { target: { kind: 'local' }, available: true }
const UNAVAILABLE_SCOPE: SettingsHostScope = {
  target: { kind: 'environment', environmentId: 'gone' },
  available: false
}

describe('useSyncedBrowserSessionHostId', () => {
  afterEach(() => {
    cleanup()
  })

  it('waits for catalog hydration before syncing initial remote hostScope and preserves inline SSH picks', async () => {
    const setBrowserSessionHostIdSpy = vi.fn()
    const { result, rerender } = renderHook(
      (props: {
        hostScope: SettingsHostScope
        catalogHydrated: boolean
        options: readonly BrowserSessionHostOption[]
      }) => {
        const [override, setOverride] = useState<ExecutionHostId | null>('local')
        const selectedHostId = useSyncedBrowserSessionHostId({
          hostScope: props.hostScope,
          catalogHydrated: props.catalogHydrated,
          fallbackHostId: 'local',
          browserSessionHostIdOverride: override,
          browserSessionHostOptions: props.options,
          setBrowserSessionHostId: (next) => {
            setBrowserSessionHostIdSpy(next)
            setOverride(next)
          }
        })
        return { selectedHostId, setOverride }
      },
      {
        initialProps: {
          hostScope: NILUX_SCOPE,
          catalogHydrated: false,
          options: [LOCAL_OPTION]
        }
      }
    )

    // Before hydration completes, must not overwrite the store with local fallback.
    expect(setBrowserSessionHostIdSpy).not.toHaveBeenCalled()

    // Once hydrated with nilux present, syncs store to runtime:nilux.
    rerender({
      hostScope: NILUX_SCOPE,
      catalogHydrated: true,
      options: [LOCAL_OPTION, NILUX_OPTION, SSH_OPTION]
    })
    await waitFor(() => expect(setBrowserSessionHostIdSpy).toHaveBeenCalledWith('runtime:nilux'))
    expect(result.current.selectedHostId).toBe('runtime:nilux')

    // After syncing, an inline SSH host pick is preserved while hostScope stays on nilux.
    setBrowserSessionHostIdSpy.mockClear()
    act(() => {
      result.current.setOverride('ssh:box')
    })
    expect(result.current.selectedHostId).toBe('ssh:box')
    expect(setBrowserSessionHostIdSpy).not.toHaveBeenCalled()

    // Switching the top-right picker overrides the inline pick.
    rerender({
      hostScope: LOCAL_SCOPE,
      catalogHydrated: true,
      options: [LOCAL_OPTION, NILUX_OPTION, SSH_OPTION]
    })
    await waitFor(() => expect(setBrowserSessionHostIdSpy).toHaveBeenCalledWith('local'))
    expect(result.current.selectedHostId).toBe('local')
  })

  it('never writes local when the picked host is unavailable', () => {
    const setBrowserSessionHostId = vi.fn()
    renderHook(() =>
      useSyncedBrowserSessionHostId({
        hostScope: UNAVAILABLE_SCOPE,
        catalogHydrated: true,
        fallbackHostId: 'local',
        browserSessionHostIdOverride: 'runtime:gone',
        browserSessionHostOptions: [LOCAL_OPTION],
        setBrowserSessionHostId
      })
    )
    expect(setBrowserSessionHostId).not.toHaveBeenCalled()
  })
})
