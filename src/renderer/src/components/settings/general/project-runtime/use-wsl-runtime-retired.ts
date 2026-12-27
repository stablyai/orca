import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { isWslHostsSettingOn } from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-hosts-setting'
import { wslHostsAvailable } from '@/runtime/hosts/wsl/use-wsl-hosts-enabled'

/** WSL hosts take new work here: the only case where a WSL host can stand in for the WSL runtime. */
export function selectWslHostsTakeNewWork(
  state: Pick<AppState, 'settings' | 'wslHostsAcceptNewWork' | 'wslHostServerFiles'>
): boolean {
  return (
    wslHostsAvailable() &&
    isWslHostsSettingOn(state.settings) &&
    state.wslHostsAcceptNewWork &&
    state.wslHostServerFiles !== 'missing'
  )
}

/** Whether the pickers retire WSL; off (today's pickers) while hosts are off, blocked or unanswered. */
export function useWslRuntimeRetired(): boolean {
  return useAppStore(selectWslHostsTakeNewWork)
}
