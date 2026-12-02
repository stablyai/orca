import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import type { UISliceCore } from './ui-slice-contract-core'
import type { UISliceContextual } from './ui-slice-contract-contextual'
import type { UISliceOffices } from './ui-slice-contract-offices'
import type {
  UISlicePersistence,
  UISlicePreferences,
  UISliceSurfaces
} from './ui-slice-contract-preferences'

export type UISlice = UISliceCore &
  UISliceContextual &
  UISlicePreferences &
  UISliceSurfaces &
  UISlicePersistence &
  UISliceOffices

type UISliceStateCreator = StateCreator<AppState, [], [], UISlice>
export type UISliceSet = Parameters<UISliceStateCreator>[0]
export type UISliceGet = Parameters<UISliceStateCreator>[1]
