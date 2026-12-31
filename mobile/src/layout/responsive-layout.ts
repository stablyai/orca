import { useContext } from 'react'
import { useWindowDimensions } from 'react-native'
import { PaneWidthContext } from './pane-size'
import {
  getResponsiveLayoutMetrics,
  type ResponsiveLayoutMetrics
} from './responsive-layout-metrics'

export type ResponsiveLayout = ResponsiveLayoutMetrics

/** For what covers the whole window, such as a sheet, from whichever side it opens. */
export function useWindowLayout(): ResponsiveLayout {
  const { width, height } = useWindowDimensions()
  return getResponsiveLayoutMetrics(width, height)
}

export function useResponsiveLayout(): ResponsiveLayout {
  const { width, height } = useWindowDimensions()
  const pane = useContext(PaneWidthContext)
  return getResponsiveLayoutMetrics(pane ?? width, height)
}
