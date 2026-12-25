import type { Translate } from '@/i18n/use-translate'
import {
  usageCredentialAccessNotice,
  type UsageCredentialAccess,
  type UsageCredentialHost
} from './usage-credential-host'

export type Bf16StatusCopy = { title?: string; help?: string }

export function bf16StatusCopy({
  host,
  hostNamed,
  access,
  detailsUnavailable,
  apiKeyConfigured,
  envKeyConfigured,
  t
}: {
  host: UsageCredentialHost
  hostNamed: boolean
  access: UsageCredentialAccess
  detailsUnavailable: boolean
  apiKeyConfigured: boolean
  envKeyConfigured: boolean
  t: Translate
}): Bf16StatusCopy {
  const accessNotice = usageCredentialAccessNotice(host, access, t, hostNamed)
  if (accessNotice) {
    return { title: accessNotice }
  }
  if (detailsUnavailable) {
    return {
      help: t(
        'auto.components.settings.Bf16AccountsSection.detailsUnavailable',
        'bf16.ai API key details are only readable on the computer running Orca.'
      )
    }
  }
  if (apiKeyConfigured) {
    return {
      title: t('auto.components.settings.Bf16AccountsSection.keyStored', 'API key saved'),
      help:
        host.label === null
          ? t(
              'auto.components.settings.Bf16AccountsSection.keyStoredHelp',
              'Stored locally and sent only to api.bf16.ai for balance checks. Takes priority over BF16_API_KEY.'
            )
          : !hostNamed
            ? t(
                'auto.components.settings.Bf16AccountsSection.keyStoredOnHostHelpNoName',
                'Stored on the remote server and sent from there only to api.bf16.ai for balance checks. Takes priority over BF16_API_KEY.'
              )
            : t(
                'auto.components.settings.Bf16AccountsSection.keyStoredOnHostHelp',
                'Stored on {{host}} and sent from there only to api.bf16.ai for balance checks. Takes priority over BF16_API_KEY.',
                { host: host.label }
              )
    }
  }
  if (envKeyConfigured) {
    return {
      title: t(
        'auto.components.settings.Bf16AccountsSection.usingEnv',
        'Using BF16_API_KEY from environment'
      ),
      help:
        host.label === null
          ? t(
              'auto.components.settings.Bf16AccountsSection.usingEnvHelp',
              'Orca reads BF16_API_KEY from this computer’s environment. Save a key below to override it.'
            )
          : !hostNamed
            ? t(
                'auto.components.settings.Bf16AccountsSection.usingEnvOnHostHelpNoName',
                'Orca reads BF16_API_KEY from the remote server’s environment. Save a key below to override it.'
              )
            : t(
                'auto.components.settings.Bf16AccountsSection.usingEnvOnHostHelp',
                'Orca reads BF16_API_KEY from {{host}}’s environment. Save a key below to override it.',
                { host: host.label }
              )
    }
  }
  return {
    title: t(
      'auto.components.settings.Bf16AccountsSection.notConfigured',
      'No bf16.ai API key linked'
    ),
    help:
      host.label === null
        ? t(
            'auto.components.settings.Bf16AccountsSection.notConfiguredHelp',
            'Save a bf16.ai API key below, or set BF16_API_KEY in your environment.'
          )
        : !hostNamed
          ? t(
              'auto.components.settings.Bf16AccountsSection.notConfiguredOnHostHelpNoName',
              'Save a bf16.ai API key below, or set BF16_API_KEY on the remote server.'
            )
          : t(
              'auto.components.settings.Bf16AccountsSection.notConfiguredOnHostHelp',
              'Save a bf16.ai API key below, or set BF16_API_KEY on {{host}}.',
              { host: host.label }
            )
  }
}
