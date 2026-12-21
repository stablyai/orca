import { pendingAgentHookBirthProof } from '../../../agent-hooks/installation/agent-hook-birth-proof'
import { piTitlebarExtensionService } from '../../managed-extensions/titlebar-extension-service'

export type PiManagedExtensionsMode = 'all' | 'non-status' | 'none'

export type PiManagedExtensionsGate = (() => boolean) & {
  resolveMode?: () => PiManagedExtensionsMode
}

export function createPiManagedExtensionsGate(
  resolveMode: () => PiManagedExtensionsMode
): PiManagedExtensionsGate {
  return Object.assign(() => resolveMode() === 'all', { resolveMode })
}

export function installPiRpcManagedExtensions(
  accountDir: string,
  managedExtensionsEnabled: PiManagedExtensionsGate | undefined
): void | Promise<void> {
  if (!managedExtensionsEnabled) {
    return
  }
  const resolveMode = (): PiManagedExtensionsMode =>
    managedExtensionsEnabled.resolveMode
      ? managedExtensionsEnabled.resolveMode()
      : managedExtensionsEnabled()
        ? 'all'
        : 'none'
  const install = (): void => {
    const mode = resolveMode()
    if (mode === 'none') {
      return
    }
    piTitlebarExtensionService.installManagedExtensions(accountDir, 'pi', {
      includeStatusExtension: mode === 'all'
    })
  }
  const proof = pendingAgentHookBirthProof()
  return proof ? proof.then(install) : install()
}
