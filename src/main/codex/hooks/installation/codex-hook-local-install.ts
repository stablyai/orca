import type { AgentHookInstallStatus } from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import type {
  CodexHookAnswer,
  CodexHookHashes
} from '../../trust/hooks/codex-hook-trust-derivation'
import { finishCodexHookPass, runCodexHookPassEffectsOffMain } from './codex-hook-pass-off-main'
import type { CodexLaunchConfigPreparation } from './codex-hook-launch-preparation'

export async function installCodexHooksExclusively(
  runtimeHomePath: string,
  hashes: CodexHookHashes | undefined,
  getStatus: (runtimeHomePath: string) => AgentHookInstallStatus,
  onComplete?: () => void,
  configPreparation?: CodexLaunchConfigPreparation,
  statusAnswer?: CodexHookAnswer | null
): Promise<AgentHookInstallStatus> {
  const effects = await runCodexHookPassEffectsOffMain(
    {
      mode: 'install',
      runtimeHomePath,
      ...(hashes !== undefined ? { hashes } : {}),
      ...(statusAnswer !== undefined ? { statusAnswer } : {})
    },
    configPreparation
  )
  return finishCodexHookPass(runtimeHomePath, effects, getStatus, onComplete)
}
