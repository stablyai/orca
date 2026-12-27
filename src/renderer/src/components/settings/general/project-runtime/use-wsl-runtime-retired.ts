import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { isWslHostsSettingOn } from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-hosts-setting'
import { wslHostsAvailable } from '@/runtime/hosts/wsl/use-wsl-hosts-enabled'

type NewWorkState = Pick<AppState, 'wslHostsAcceptNewWork' | 'wslHostServerFiles'>

/** WSL hosts take new work here: the only case where a WSL host can stand in for the WSL runtime. */
export function selectWslHostsTakeNewWork(
  state: NewWorkState & Pick<AppState, 'settings'>
): boolean {
  return selectWslRuntimeRetired(state) && isWslHostsSettingOn(state.settings)
}

/** The user's own switch doesn't count: they can turn it on. */
function selectWslRuntimeRetired(state: NewWorkState): boolean {
  return (
    wslHostsAvailable() && state.wslHostsAcceptNewWork && state.wslHostServerFiles !== 'missing'
  )
}

/** Whether the pickers retire WSL; they keep it while hosts are blocked or unanswered. */
export function useWslRuntimeRetired(): boolean {
  return useAppStore(selectWslRuntimeRetired)
}
