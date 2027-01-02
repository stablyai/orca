import type { Translate } from '@/i18n/use-translate'
import type { AppState } from '@/store/types'

type CredentialRequest = AppState['sshCredentialQueue'][number]

type CredentialPromptCopy = {
  /** Stands right before the host's name. */
  intro: string
  fieldLabel: string
  placeholder: string
  submitLabel: string
}

export function sshCredentialPromptCopy(
  request: Pick<CredentialRequest, 'kind' | 'detail'>,
  t: Translate
): CredentialPromptCopy {
  if (request.kind === 'keyboard-interactive') {
    return {
      intro: t(
        'auto.components.settings.SshPassphraseDialog.981352fb42',
        'Complete the verification challenge for'
      ),
      // The server words its own question.
      fieldLabel: request.detail,
      placeholder: t('auto.components.settings.SshPassphraseDialog.456516603b', 'Enter response'),
      submitLabel: t('auto.components.settings.SshPassphraseDialog.c624f64b86', 'Continue')
    }
  }
  if (request.kind === 'password') {
    return {
      intro: t('auto.components.settings.SshPassphraseDialog.dbf9b6f2d0', 'Enter the password for'),
      fieldLabel: t(
        'auto.components.settings.SshPassphraseDialog.cab3d5f5a5',
        'Password for {{value0}}',
        { value0: request.detail }
      ),
      placeholder: t('auto.components.settings.SshPassphraseDialog.abaa0dc653', 'Enter password'),
      submitLabel: t('auto.components.settings.SshPassphraseDialog.bec2c1318f', 'Connect')
    }
  }
  return {
    intro: t('auto.components.settings.SshPassphraseDialog.ce4fdf7914', 'Enter the passphrase for'),
    fieldLabel: t(
      'auto.components.settings.SshPassphraseDialog.8a349e3fac',
      'Passphrase for {{value0}}',
      { value0: request.detail }
    ),
    placeholder: t('auto.components.settings.SshPassphraseDialog.c3ce71aad6', 'Enter passphrase'),
    submitLabel: t('auto.components.settings.SshPassphraseDialog.405066423c', 'Unlock')
  }
}
