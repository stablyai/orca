import { useContext } from 'react'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { InsideBottomDrawerContext } from './bottom-drawer-modal-host-scope'

/** The ground of a page that opens over a whole screen or inside a sheet: that of whichever it is in. */
export function usePageSurface(): string {
  const colors = useMobileColors()
  return useContext(InsideBottomDrawerContext) ? colors.sheetSurface : colors.panelPage
}
