import { join } from 'node:path'
import { getPiChatRosterExtensionSource } from '../../managed-extensions/agent-status/agent-status-extension-source'
import { piTitlebarExtensionService } from '../../managed-extensions/titlebar-extension-service'
import type { PiRpcFamilyAgent } from '../pi-rpc-family'
import type { PiRpcLaunchPartDeps } from './rpc-launch-resolution'
import { writePiExtensionFile } from './pi-extension-file'

export type PiExtensionPolicy = { managed: boolean; rosterFallback: boolean }

// Keep launches without a fallback synchronous, including managed refreshes.
export function preparePiChatRoster(
  deps: PiRpcLaunchPartDeps,
  accountDirectory: string,
  agent: PiRpcFamilyAgent = 'pi'
): Promise<string | undefined> | undefined {
  const policy = deps.extensionPolicy?.()
  const managed = policy?.managed
    ? piTitlebarExtensionService.installManagedExtensions(accountDirectory, agent)
    : undefined
  if (agent !== 'pi' || !policy?.rosterFallback || managed?.statusExtensionPath) {
    return undefined
  }
  return writePiExtensionFile(
    join(deps.dataDirectory, 'pi-native-chat'),
    'orca-subagents.ts',
    getPiChatRosterExtensionSource()
  ).catch((error) => {
    deps.logger?.warn('Pi chat starts without its subagent roster', {
      scope: 'pi-subagents',
      error
    })
    return undefined
  })
}
