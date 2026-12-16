import {
  getSettingsFocusedExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../../shared/execution-host/execution-host'
import type { AppState } from '@/store/types'

export function hasLocalDesktopFocus(
  state: Pick<AppState, 'activeWorkspaceExecutionHostId' | 'settings'>
): boolean {
  return (
    state.activeWorkspaceExecutionHostId === LOCAL_EXECUTION_HOST_ID &&
    !!state.settings &&
    getSettingsFocusedExecutionHostId(state.settings) === LOCAL_EXECUTION_HOST_ID
  )
}
