import { useContext } from 'react'
import { useWindowDimensions } from 'react-native'
import { PaneWidthContext } from './pane-size'
import {
  getResponsiveLayoutMetrics,
  type ResponsiveLayoutMetrics
} from './responsive-layout-metrics'

export type ResponsiveLayout = ResponsiveLayoutMetrics

export function useResponsiveLayout(): ResponsiveLayout {
  const { width, height } = useWindowDimensions()
  const pane = useContext(PaneWidthContext)
  return getResponsiveLayoutMetrics(pane ?? width, height)
}
