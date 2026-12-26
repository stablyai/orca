import type { Translate } from '@/i18n/use-translate'
import {
  usageCredentialAccessNotice,
  type UsageCredentialAccess,
  type UsageCredentialHost
} from './usage-credential-host'

export type DeepSeekStatusCopy = { title?: string; help?: string }

export function deepSeekStatusCopy({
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
}): DeepSeekStatusCopy {
  const accessNotice = usageCredentialAccessNotice(host, access, t, hostNamed)
  if (accessNotice) {
    return { title: accessNotice }
  }
  if (detailsUnavailable) {
    return {
      help: t(
        'auto.components.settings.DeepSeekAccountsSection.detailsUnavailable',
        'DeepSeek API key details are only readable on the computer running Orca.'
      )
    }
  }
  if (apiKeyConfigured) {
    return {
      title: t('auto.components.settings.DeepSeekAccountsSection.keyStored', 'API key saved'),
      help:
        host.label === null
          ? t(
              'auto.components.settings.DeepSeekAccountsSection.keyStoredHelp',
              'Stored locally and sent only to api.deepseek.com for balance checks. Takes priority over DEEPSEEK_API_KEY.'
            )
          : !hostNamed
            ? t(
                'auto.components.settings.DeepSeekAccountsSection.keyStoredOnHostHelpNoName',
                'Stored on the remote server and sent from there only to api.deepseek.com for balance checks. Takes priority over DEEPSEEK_API_KEY.'
              )
            : t(
                'auto.components.settings.DeepSeekAccountsSection.keyStoredOnHostHelp',
                'Stored on {{host}} and sent from there only to api.deepseek.com for balance checks. Takes priority over DEEPSEEK_API_KEY.',
                { host: host.label }
              )
    }
  }
  if (envKeyConfigured) {
    return {
      title: t(
        'auto.components.settings.DeepSeekAccountsSection.usingEnv',
        'Using DEEPSEEK_API_KEY from environment'
      ),
      help:
        host.label === null
          ? t(
              'auto.components.settings.DeepSeekAccountsSection.usingEnvHelp',
              'Orca reads DEEPSEEK_API_KEY from this computer’s environment. Save a key below to override it.'
            )
          : !hostNamed
            ? t(
                'auto.components.settings.DeepSeekAccountsSection.usingEnvOnHostHelpNoName',
                'Orca reads DEEPSEEK_API_KEY from the remote server’s environment. Save a key below to override it.'
              )
            : t(
                'auto.components.settings.DeepSeekAccountsSection.usingEnvOnHostHelp',
                'Orca reads DEEPSEEK_API_KEY from {{host}}’s environment. Save a key below to override it.',
                { host: host.label }
              )
    }
  }
  return {
    title: t(
      'auto.components.settings.DeepSeekAccountsSection.notConfigured',
      'No DeepSeek API key linked'
    ),
    help:
      host.label === null
        ? t(
            'auto.components.settings.DeepSeekAccountsSection.notConfiguredHelp',
            'Save a DeepSeek API key below, or set DEEPSEEK_API_KEY in your environment.'
          )
        : !hostNamed
          ? t(
              'auto.components.settings.DeepSeekAccountsSection.notConfiguredOnHostHelpNoName',
              'Save a DeepSeek API key below, or set DEEPSEEK_API_KEY on the remote server.'
            )
          : t(
              'auto.components.settings.DeepSeekAccountsSection.notConfiguredOnHostHelp',
              'Save a DeepSeek API key below, or set DEEPSEEK_API_KEY on {{host}}.',
              { host: host.label }
            )
  }
}
