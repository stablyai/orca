import { toast } from 'sonner'
import type { CreateWorktreeResult } from '#shared/worktree/create-types'
import {
  STARTUP_PROMPT_RECOVERY_WARNING,
  startupPromptRecoveryAgentName,
  stripStartupPromptRecoveryWarning
} from '#shared/worktree/creation/startup-prompt-recovery-warning'
import { translate } from '@/i18n/i18n'
import { copyAgentLaunchPrompt } from '@/lib/agent-session/launch/prompt/copy-agent-launch-prompt'
import { localizeWslDistroHoldText } from '@/runtime/hosts/wsl/wsl-distro-hold-copy'

/** The host's create warning; a held terminal reads in the user's language, naming its distro. */
export function showWorktreeCreateWarningToast(
  result: Pick<CreateWorktreeResult, 'warning' | 'staleBase' | 'startupTerminal'>,
  startupPrompt?: string
): void {
  // The stale base has its own card; hosts repeat it here for clients that only know `warning`.
  const warning = result.staleBase
    ? result.warning?.split(result.staleBase.message).join('').trim()
    : result.warning
  if (warning) {
    const message = localizeCreateWarning(result, warning)
    const copyAction = startupPromptNotSubmittedAction(result, startupPrompt)
    if (copyAction) {
      toast.warning(message, copyAction)
    } else {
      toast.warning(message)
    }
  }
}

function localizeCreateWarning(
  result: Pick<CreateWorktreeResult, 'startupTerminal'>,
  warning: string
): string {
  if (result.startupTerminal?.promptNotSubmitted === true) {
    const recovery = stripStartupPromptRecoveryWarning(warning)
    if (recovery) {
      const localized = translate(
        'agentLaunch.promptNotSubmitted',
        STARTUP_PROMPT_RECOVERY_WARNING,
        { agent: startupPromptRecoveryAgentName(recovery.agent) }
      )
      const earlier = localizeWslDistroHoldText(recovery.precedingWarning)
      return earlier ? `${earlier} ${localized}` : localized
    }
  }
  return localizeWslDistroHoldText(warning)
}

/** Only a refused startup prompt offers the caller-held text back on explicit Copy. */
function startupPromptNotSubmittedAction(
  result: Pick<CreateWorktreeResult, 'startupTerminal'>,
  startupPrompt: string | undefined
): { action: { label: string; onClick: () => void } } | undefined {
  if (result.startupTerminal?.promptNotSubmitted !== true || !startupPrompt) {
    return undefined
  }
  return {
    action: {
      label: translate('menu.copy', 'Copy'),
      onClick: () => {
        void copyAgentLaunchPrompt(startupPrompt)
      }
    }
  }
}
