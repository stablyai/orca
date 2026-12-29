import { translate } from '@/i18n/i18n'
import { copyClipboardText } from '@/lib/clipboard/copy-clipboard-text'
import { buildAgentFeatureSkillInstallCommand } from '@/lib/skills/installation/agent-feature-install-commands'
import {
  buildSkillCommandForRuntime,
  type LocalAgentRuntime
} from '../../../../lib/skills/runtime/skill-runtime-command'

// COMPAT(wsl-bridge): removed when WSL runs as an orcad host.
/** Copy the WSL skill-install command; returns the unwrapped command, or null after a failure toast. */
export async function copyWslCapabilitySkillCommand(
  skillNames: readonly string[],
  agentRuntime: LocalAgentRuntime | undefined
): Promise<string | null> {
  const command = buildAgentFeatureSkillInstallCommand(skillNames)
  const copied = await copyClipboardText({
    text: buildSkillCommandForRuntime(command, agentRuntime),
    failureMessage: translate('browser.grabToast.copyFailed', "Couldn't copy")
  })
  return copied ? command : null
}
