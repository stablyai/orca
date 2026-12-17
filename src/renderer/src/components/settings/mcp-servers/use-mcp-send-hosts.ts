// The hosts a server can be sent to from the one Settings shows, and this window's choice to send
// saved headers and keys with it.
import { useMemo } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { translateLocalExecutionHostLabel } from '@/runtime/hosts/display/execution-host-label'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { McpSendHost } from './mcp-server-send-to-hosts'

const SEND_KEYS_STORAGE_KEY = 'topo.mcpServers.sendSavedKeys.v1'

export function readSendKeys(): boolean {
  try {
    return window.localStorage.getItem(SEND_KEYS_STORAGE_KEY) !== 'false'
  } catch {
    return true
  }
}

export function writeSendKeys(value: boolean): void {
  try {
    window.localStorage.setItem(SEND_KEYS_STORAGE_KEY, String(value))
  } catch {
    // This window keeps the choice for now; the next one starts from the default.
  }
}

/** Every host but `source`: this computer and the user's saved servers. */
export function useMcpSendHosts(source: RuntimeClientTarget): McpSendHost[] {
  const environments = useAppStoreKey('runtimeEnvironments')
  const sourceKey = getRuntimeTargetHostId(source)
  return useMemo(() => {
    const local: RuntimeClientTarget = { kind: 'local' }
    const hosts: McpSendHost[] = [
      {
        key: getRuntimeTargetHostId(local),
        name: translateLocalExecutionHostLabel(),
        target: local
      },
      ...environments.map((environment) => {
        const target: RuntimeClientTarget = { kind: 'environment', environmentId: environment.id }
        return { key: getRuntimeTargetHostId(target), name: environment.name, target }
      })
    ]
    return hosts.filter((host) => host.key !== sourceKey)
  }, [environments, sourceKey])
}
