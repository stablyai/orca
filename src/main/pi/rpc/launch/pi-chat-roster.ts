import { join } from 'node:path'
import { getPiChatRosterExtensionSource } from '../../managed-extensions/agent-status/agent-status-extension-source'
import { piTitlebarExtensionService } from '../../managed-extensions/titlebar-extension-service'
import type { PiRpcLaunchPartDeps } from './rpc-launch-resolution'
import { writePiExtensionFile } from './pi-extension-file'

export type PiExtensionPolicy = { managed: boolean; rosterFallback: boolean }

// Keep launches without a fallback synchronous, including managed refreshes.
export function preparePiChatRoster(
  deps: PiRpcLaunchPartDeps,
  accountDirectory: string
): Promise<string | undefined> | undefined {
  const policy = deps.extensionPolicy?.()
  const managed = policy?.managed
    ? piTitlebarExtensionService.installManagedExtensions(accountDirectory, 'pi')
    : undefined
  if (!policy?.rosterFallback || managed?.statusExtensionPath) {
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
