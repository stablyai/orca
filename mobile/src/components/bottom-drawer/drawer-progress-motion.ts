import type { SharedValue } from 'react-native-reanimated'

// Natively Reanimated already runs the drawer's motion on the UI thread.
export {
  animateDrawerProgress as moveDrawerProgress,
  stopDrawerProgressAnimation as stopDrawerProgress
} from './drawer-progress-reanimated'

const NO_LAYERS = { sheetRef: undefined, backdropRef: undefined }

/** Refs for the views the page moves on the compositor; natively there are none. */
export function useDrawerPageLayers(_args: {
  progress: SharedValue<number>
  fade: SharedValue<number>
  sheetHeight: SharedValue<number>
  lift: SharedValue<number>
  screenHeight: number
}): { sheetRef?: (node: unknown) => void; backdropRef?: (node: unknown) => void } {
  return NO_LAYERS
}
