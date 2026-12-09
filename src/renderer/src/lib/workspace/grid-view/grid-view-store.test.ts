import { expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { addWorkspaceToGridView, canUseGridView, gridViewStore } from './grid-view-store'

it('keeps the grid off until the experimental setting is turned on', () => {
  const defaults = getDefaultSettings('/home')
  useAppStore.setState({ settings: defaults })
  expect(canUseGridView()).toBe(false)
  expect(addWorkspaceToGridView('b', 'a')).toBe(false)
  expect(gridViewStore.getState().columns).toEqual([])

  useAppStore.setState({ settings: { ...defaults, experimentalGridView: true } })
  expect(canUseGridView()).toBe(true)
  expect(addWorkspaceToGridView('b', 'a')).toBe(true)
  expect(gridViewStore.getState().columns).toEqual([['a'], ['b']])
})
