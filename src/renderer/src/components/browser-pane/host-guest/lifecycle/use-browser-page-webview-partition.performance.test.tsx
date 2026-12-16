// @vitest-environment happy-dom
// #67602: each mounted browser page read its local profile on every unrelated store update.
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import { useBrowserPageWebviewPartition } from './use-browser-page-webview-partition'

afterEach(() => {
  cleanup()
  useAppStore.setState(useAppStore.getInitialState(), true)
  vi.useRealTimers()
})

function Page() {
  const partition = useBrowserPageWebviewPartition({
    sessionProfileId: null,
    sessionPartition: null
  })
  return <div>{partition}</div>
}

it('skips unrelated writes but refreshes mounted pages when the local partition changes', () => {
  vi.useFakeTimers()
  let reads = 0
  const profiles = new Proxy(useAppStore.getState().browserSessionProfilesByHostId, {
    get(target, key) {
      if (key === LOCAL_EXECUTION_HOST_ID) {
        reads++
      }
      return Reflect.get(target, key)
    }
  })
  useAppStore.setState({ browserSessionProfilesByHostId: profiles })
  const ui = render(
    <>
      <Page />
      <Page />
    </>
  )
  reads = 0
  act(() => {
    useAppStore.setState((s) => ({ sortEpoch: s.sortEpoch + 1 }))
  })
  expect(reads).toBe(0)
  act(() => {
    useAppStore.setState({
      browserSessionProfilesByHostId: {
        [LOCAL_EXECUTION_HOST_ID]: [
          {
            id: 'default',
            partition: 'persist:changed',
            scope: 'default',
            label: 'Default',
            source: null
          }
        ]
      }
    })
  })
  expect(ui.getAllByText('persist:changed')).toHaveLength(2)
})
