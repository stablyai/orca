import { useTranslate } from '@/i18n/use-translate'
import type { QuiboSecretsAnswer } from './quibo-secrets-client'

type Problem = Exclude<QuiboSecretsAnswer, { status: 'ready' }>

/** Says why the secrets of a computer were not read or changed. */
export function useQuiboSecretProblem(computer: string): (problem: Problem) => string {
  const t = useTranslate()
  return (problem) => {
    if (problem.status === 'needs-update') {
      return t(
        'quibo.shell.secrets.needsUpdate',
        'Quibo on {{computer}} needs a newer version for these secrets.',
        { computer }
      )
    }
    if (problem.status === 'no-answer') {
      return t(
        'quibo.shell.secrets.noAnswer',
        'No answer from {{computer}}. A change may not have been saved.',
        { computer }
      )
    }
    switch (problem.reason) {
      case 'no-organisation':
        return t(
          'quibo.shell.secrets.noOrganisation',
          'This organisation is not set up on {{computer}}, so its secrets cannot be kept there.',
          { computer }
        )
      case 'cannot-seal':
        return t(
          'quibo.shell.secrets.cannotSeal',
          'The operating system of {{computer}} cannot seal secrets now, so Quibo does not save any there. Unlock its password store (Keychain, or the keyring on Linux). A server without a desktop session has none.',
          { computer }
        )
      case 'name':
        return t(
          'quibo.shell.secrets.badName',
          'This name cannot be used. Start with a letter or _, and avoid names the system uses, such as PATH.'
        )
      case 'no-app':
        return t(
          'quibo.shell.secrets.noApp',
          'This app is not added to Quibo on {{computer}} any more.',
          { computer }
        )
      case 'file':
      case 'missing':
        return t(
          'quibo.shell.secrets.unreadable',
          'The saved secrets on {{computer}} could not be read or written. Nothing was changed.',
          { computer }
        )
    }
  }
}
