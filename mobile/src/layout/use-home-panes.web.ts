import { readPageComputers } from '../mobile-web-shell/bridge/app-page/page-computers'
import { usePageGeometry } from './reserved-regions.web'

/** Whether Home stands beside the screens it opens: the app's own page, on an iPhone Duo. */
export function useHomePanes(): boolean {
  const { directionPadAvailable } = usePageGeometry()
  return readPageComputers() !== null && directionPadAvailable === true
}
