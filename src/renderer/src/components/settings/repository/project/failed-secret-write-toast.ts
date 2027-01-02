import { toast } from 'sonner'
import { isBackendOutcomeUnknown } from '#shared/backend/backend-document-ipc'
import type { Translate } from '@/i18n/use-translate'
import { isProjectSecretsMethodUnsupportedError } from '@/lib/project-secrets/project-secret-host-client'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { isReplyLost } from '@/runtime/rpc/calls/remembered-runtime-write'
import { isRuntimeRequestUnsent } from '@/runtime/rpc/calls/runtime-rpc-result'
import { isServerTooOldError } from '@/runtime/rpc/compatibility/runtime-protocol-compat'

type FailedSecretWrite = {
  action: 'save' | 'clear'
  name: string
  /** Null for this device. */
  host: string | null
  /** Whether the secret's own call left, not just a settings or version call before it. */
  sent: boolean
  missingProvider?: 'aws' | 'onepassword' | null
  secretValue?: string
}

export function toastFailedSecretWrite(
  t: Translate,
  error: unknown,
  write: FailedSecretWrite
): void {
  const replyLost = isReplyLost(error)
  const unconfirmed = isBackendOutcomeUnknown(error) || (write.sent && replyLost)
  const title = unconfirmed ? unconfirmedTitle(t, write) : failedTitle(t, write)
  const description = unconfirmed
    ? unconfirmedAdvice(t, write)
    : replyLost || isRuntimeRequestUnsent(error)
      ? t('settings.project.secrets.reconnectToRetry', 'Reconnect the computer, then try again.')
      : refusedReason(t, error, write)
  toast.error(title, { description })
}

function failedTitle(t: Translate, { action, name, host }: FailedSecretWrite): string {
  const on = { name, host }
  if (host === null) {
    return action === 'save'
      ? t('settings.project.secrets.saveFailedHere', "Couldn't save {{name}} on this device.", on)
      : t('settings.project.secrets.clearFailedHere', "Couldn't clear {{name}} on this device.", on)
  }
  return action === 'save'
    ? t('settings.project.secrets.saveFailedOnHost', "Couldn't save {{name}} on {{host}}.", on)
    : t('settings.project.secrets.clearFailedOnHost', "Couldn't clear {{name}} on {{host}}.", on)
}

function unconfirmedTitle(t: Translate, { action, name, host }: FailedSecretWrite): string {
  const on = { name, host }
  if (host === null) {
    return action === 'save'
      ? t(
          'settings.project.secrets.saveUnsureHere',
          '{{name}} may not be saved on this device.',
          on
        )
      : t(
          'settings.project.secrets.clearUnsureHere',
          '{{name}} may still be saved on this device.',
          on
        )
  }
  return action === 'save'
    ? t('settings.project.secrets.saveUnsureOnHost', '{{name}} may not be saved on {{host}}.', on)
    : t(
        'settings.project.secrets.clearUnsureOnHost',
        '{{name}} may still be saved on {{host}}.',
        on
      )
}

function unconfirmedAdvice(t: Translate, { action }: FailedSecretWrite): string {
  return action === 'save'
    ? t(
        'settings.project.secrets.saveAgain',
        'Orca got no answer. Save the secret again to be sure.'
      )
    : t(
        'settings.project.secrets.clearAgain',
        'Orca got no answer. Clear the value again to be sure.'
      )
}

function refusedReason(
  t: Translate,
  error: unknown,
  { missingProvider, secretValue }: FailedSecretWrite
): string {
  if (isProjectSecretsMethodUnsupportedError(error) || isServerTooOldError(error)) {
    return t('settings.project.secrets.updateToRetry', 'Update Orca there, then try again.')
  }
  if (missingProvider === 'aws') {
    return t(
      'settings.project.secrets.awsNotSetup',
      "AWS Secrets Manager isn't set up for this project."
    )
  }
  if (missingProvider === 'onepassword') {
    return t('settings.project.secrets.opNotSetup', "1Password isn't set up for this project.")
  }
  const reason = readIpcErrorDetail(error)
  return reason && !(secretValue && reason.includes(secretValue))
    ? reason
    : t('components.native-chat.writeNotice.tryAgain', 'Try again.')
}
