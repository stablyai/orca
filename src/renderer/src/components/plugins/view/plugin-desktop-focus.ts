import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import type { AppState } from '@/store/types'

export function hasLocalDesktopFocus(
  state: Pick<AppState, 'activeWorkspaceExecutionHostId' | 'settings'>
): boolean {
  return (
    !isWebClientLocation() &&
    !!state.settings &&
    state.activeWorkspaceExecutionHostId === LOCAL_EXECUTION_HOST_ID
  )
}
