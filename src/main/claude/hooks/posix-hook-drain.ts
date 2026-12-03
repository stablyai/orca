import { readFile } from 'node:fs/promises'
import type { AgentHookInstallStatus } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { restoreManagedScript } from '../../agent-hooks/installation/scripts/managed-hook-script-refresh'
import { getSharedManagedScriptPath } from '../../agent-hooks/installation/scripts/managed-hook-script-path'
import { resolveProviderExecPath } from '../../provider-process/provider-exec-path'

/** Use this host's bundled ELF, including orcad's ABI-specific build. */
export async function installClaudeHookDrain(
  status: AgentHookInstallStatus,
  shouldContinue?: () => boolean
): Promise<AgentHookInstallStatus> {
  if (process.platform === 'linux' && status.state === 'installed') {
    try {
      const bytes = await readFile(resolveProviderExecPath())
      // Unpackaged checkouts can still have a binary built before this mode existed.
      if (bytes.includes('--drain-hook-stdin\0') && shouldContinue?.() !== false) {
        await restoreManagedScript(
          getSharedManagedScriptPath(`claude-hook-drain-linux-${process.arch}`),
          bytes
        )
      }
    } catch {
      // The portable drain is already registered.
    }
  }
  return status
}
