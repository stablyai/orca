import { hostRoundsWindowCorners } from '../../../../shared/app-lifecycle/windows/window-corner-rounding'
import { rendererWindowMaterialHost } from './window-material-runtime'

/** Lets main.css square the shell card where the window's own corners are square (Windows 10, #58997). */
export function applyWindowCornerShapeToDocument(): void {
  if (!hostRoundsWindowCorners(rendererWindowMaterialHost())) {
    document.documentElement.dataset.squareWindowCorners = ''
  }
}
