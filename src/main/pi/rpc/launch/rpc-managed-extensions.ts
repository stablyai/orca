import { runSyncOrAfterAgentHookBirthProof } from '../../../agent-hooks/installation/agent-hook-birth-proof'
import { piTitlebarExtensionService } from '../../managed-extensions/titlebar-extension-service'

export function installPiRpcManagedExtensions(
  accountDir: string,
  managedExtensionsEnabled: (() => boolean) | undefined
): void | Promise<void> {
  if (!managedExtensionsEnabled) {
    return
  }
  return runSyncOrAfterAgentHookBirthProof(() => {
    if (managedExtensionsEnabled()) {
      piTitlebarExtensionService.installManagedExtensions(accountDir, 'pi')
    }
  })
}
