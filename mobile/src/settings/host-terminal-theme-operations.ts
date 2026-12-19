import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc/rpc-operation'
import type { RpcCompatibleReader } from '../transport/rpc/rpc-operation-contract'
import {
  hostTerminalThemeSettingsFromReply,
  type HostTerminalThemeSettings
} from './host-terminal-theme-model'

const hostTerminalThemeReader: RpcCompatibleReader<
  unknown,
  'host-terminal-theme',
  HostTerminalThemeSettings
> = (raw) => ({
  compatible: true,
  variant: 'host-terminal-theme',
  value: hostTerminalThemeSettingsFromReply(raw),
  salvage: { droppedPaths: [], droppedCount: 0 }
})

export const hostTerminalThemeRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'settings.host-terminal-theme-or-skip',
    method: 'settings.get',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: hostTerminalThemeReader
  })
)

// Replies with the host's settings after the write, so the screen shows what the host kept.
export const hostTerminalThemeWrite = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'settings.update-host-terminal-theme-or-skip',
    method: 'settings.update',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: hostTerminalThemeReader
  })
)
