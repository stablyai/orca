import { translate } from '@/i18n/i18n'
import type { ConfirmationDialogContextValue } from '@/lib/confirmation/confirmation-dialog-context'
import type { AiVaultSession } from '#shared/ai-vault/contracts/ai-vault-types'
import {
  aiVaultChatFolderRequest,
  type AiVaultChatFolderSession
} from '#shared/ai-vault/resume/ai-vault-resume-preparation'
import { aiVaultResumeUsesOldFolder } from '#shared/ai-vault/resume/ai-vault-moved-folder'

export type HistorySession = AiVaultChatFolderSession & Pick<AiVaultSession, 'movedTo'>

/** Every start from a history row goes through here: its host says where the folder is now, and the user where to go on. Null when it must not start. */
export async function historySessionToStart<S extends HistorySession>(
  session: S,
  confirm: ConfirmationDialogContextValue | null,
  options: { canHandOff?: boolean; signal?: AbortSignal } = {}
): Promise<S | null> {
  const current = await historySessionInCurrentFolder(session)
  return (await confirmOldFolderResume(current, confirm, options)) ? current : null
}

/** The row itself may be from before the move. A host that can't answer throws, so nothing starts. */
export async function historySessionInCurrentFolder<S extends HistorySession>(
  session: S
): Promise<S> {
  const request = aiVaultChatFolderRequest(session)
  const answer = request && (await window.api.aiVault.prepareSessionResume(request)).chatFolder
  return answer ? { ...session, movedTo: answer.movedTo } : session
}

async function confirmOldFolderResume(
  session: Pick<AiVaultSession, 'agent' | 'cwd' | 'movedTo'>,
  confirm: ConfirmationDialogContextValue | null,
  options: { canHandOff?: boolean; signal?: AbortSignal }
): Promise<boolean> {
  if (!session.cwd || !aiVaultResumeUsesOldFolder(session)) {
    return true
  }
  if (!confirm) {
    return false
  }
  const explanation = translate(
    'aiVault.oldFolder.description',
    'This chat ran in {{folder}}, the workspace’s folder before it moved to a Windows drive. If you resume it there, the agent changes the files in that folder, not the ones in your workspace.',
    { folder: session.cwd }
  )
  return confirm({
    title: translate('aiVault.oldFolder.title', 'Resume in the old folder?'),
    description: options.canHandOff
      ? `${explanation} ${translate(
          'aiVault.oldFolder.handOff',
          'To go on in your workspace, use “{{action}}”.',
          {
            action: translate(
              'components.agentSessionContinuation.handOffToAnotherAgent',
              'Hand Off to Agent'
            )
          }
        )}`
      : explanation,
    descriptionClassName: '[overflow-wrap:anywhere]',
    confirmLabel: translate('aiVault.oldFolder.confirm', 'Resume in the old folder'),
    initialFocus: 'cancel',
    ignoresOpeningGesture: true,
    signal: options.signal
  })
}
