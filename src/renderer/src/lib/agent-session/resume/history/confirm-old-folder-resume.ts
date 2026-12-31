import { translate } from '@/i18n/i18n'
import type { ConfirmationDialogContextValue } from '@/lib/confirmation/confirmation-dialog-context'
import type { AiVaultSession } from '#shared/ai-vault/contracts/ai-vault-types'
import { aiVaultResumeUsesOldFolder } from '#shared/ai-vault/resume/ai-vault-moved-folder'

/** Asks before a chat resumes in the folder its workspace moved out of; true when it may start. */
export async function confirmOldFolderResume(
  session: Pick<AiVaultSession, 'agent' | 'cwd' | 'movedTo'>,
  confirm: ConfirmationDialogContextValue | null,
  options: { canHandOff?: boolean; signal?: AbortSignal } = {}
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
