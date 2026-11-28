import { createContext, useContext } from 'react'
import type {
  SettingsFocusChain,
  SettingsFocusReadiness,
  SettingsNavDrawerCloseReason
} from './settings-nav-drawer-handle'

export type SettingsNavDrawerContextValue = {
  compact: boolean
  open: boolean
  parentNarrow: boolean
  drawerId: string
  /** Callback refs: the shell keeps the nodes for focus targets. */
  setToggleNode: (node: HTMLButtonElement | null) => void
  setCloseButtonNode: (node: HTMLButtonElement | null) => void
  openDrawer: () => void
  closeDrawer: (reason: SettingsNavDrawerCloseReason, options?: { owner?: number }) => void
  beginAction: () => number
  isCurrent: (token: number) => boolean
  onTokenRetired: (token: number, listener: () => void) => () => void
  requestFocus: (
    chain: SettingsFocusChain,
    options: { token: number; ready?: SettingsFocusReadiness }
  ) => void
  pickChain: () => SettingsFocusChain
}

const WIDE: SettingsNavDrawerContextValue = {
  compact: false,
  open: false,
  parentNarrow: false,
  drawerId: '',
  setToggleNode: () => {},
  setCloseButtonNode: () => {},
  openDrawer: () => {},
  closeDrawer: () => {},
  beginAction: () => 0,
  isCurrent: () => true,
  onTokenRetired: () => () => {},
  requestFocus: () => {},
  pickChain: () => []
}

export const SettingsNavDrawerContext = createContext<SettingsNavDrawerContextValue>(WIDE)

/** Compact-drawer state for the few Settings pieces that change with it; wide by default (fixtures). */
export function useSettingsNavDrawer(): SettingsNavDrawerContextValue {
  return useContext(SettingsNavDrawerContext)
}
