import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import { useHomeWorkspaceView } from './use-home-workspace-view'
import { loadHomeWorkspaceView } from './home-workspace-view'

let stored: string | null = null
const gate = Promise.withResolvers<void>()
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async () => stored,
    setItem: async (_key: string, value: string) => {
      await gate.promise
      stored = value
    }
  }
}))

it('preserves queued workspace choices when another edit follows a remount', async () => {
  let current!: ReturnType<typeof useHomeWorkspaceView>
  let renderer!: ReactTestRenderer
  function Probe() {
    current = useHomeWorkspaceView()
    return null
  }
  await act(async () => {
    renderer = create(createElement(Probe))
  })
  await act(async () => {
    current.settings.setGroupBy('computer')
    current.settings.setVisibleComputers(['desk'])
  })
  await act(async () => renderer.unmount())
  await act(async () => {
    renderer = create(createElement(Probe))
  })
  await act(async () => {
    current.settings.toggleCollapsed('computer:desk')
  })
  await act(async () => {
    gate.resolve()
  })
  await act(async () => renderer.unmount())
  expect(await loadHomeWorkspaceView()).toMatchObject({
    groupByComputer: true,
    visibleComputerIds: ['desk'],
    view: { collapsedGroups: ['computer:desk'] }
  })
})
