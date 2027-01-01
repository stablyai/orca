import type { Translate } from '@/i18n/use-translate'
import type { SettingsSearchEntry } from '../../search/settings-search'
import { searchKeywords } from '../../search/settings-search-keywords'

export function getProjectMembersSearchEntry(t: Translate): SettingsSearchEntry {
  return {
    title: t('settings.project.members.title', 'Repositories & folders'),
    description: t(
      'settings.project.members.description',
      'New workspaces include these members. Changes in linked folders are shared.'
    ),
    keywords: searchKeywords(
      [
        ['auto.components.settings.repository.search.6469de5368', 'project'],
        ['settings.project.search.multiRepo', 'multi-repo'],
        ['settings.project.search.members', 'members'],
        ['settings.project.search.repositories', 'repositories'],
        ['settings.project.search.folders', 'folders']
      ],
      t
    )
  }
}

export function getProjectEnvVarsSearchEntry(t: Translate): SettingsSearchEntry {
  return {
    title: t('settings.project.env.title', 'Environment variables'),
    description: t(
      'settings.project.env.descriptionShort',
      'Non-secret values for terminals, agents, and hooks.'
    ),
    keywords: searchKeywords(
      [
        ['auto.components.settings.repository.search.0a3a582794', 'env', { aliases: ['dotenv'] }],
        ['auto.components.settings.runtime.environments.search.ebd5369acf', 'environment'],
        ['settings.project.hub.secrets', 'Secrets & environment'],
        ['settings.project.search.variables', 'variables'],
        ['auto.components.settings.agents.search.042c551bc5', 'config']
      ],
      t
    )
  }
}

export function getProjectSecretsSearchEntry(t: Translate): SettingsSearchEntry {
  return {
    title: t('settings.project.secrets.secretsTitle', 'Secrets'),
    description: t(
      'settings.project.secrets.descriptionShort',
      'Resolved on each host when a terminal or agent starts.'
    ),
    keywords: searchKeywords(
      [
        ['settings.project.secrets.secretsTitle', 'Secrets', { aliases: ['aws', '1password'] }],
        ['auto.components.settings.repository.search.0a3a582794', 'env'],
        ['settings.browser.passwords.searchKeywords.vault', 'vault'],
        ['auto.components.settings.accounts.search.7118d2f908', 'credentials']
      ],
      t
    )
  }
}

export function getProjectProxySearchEntry(t: Translate): SettingsSearchEntry {
  return {
    title: t('settings.project.proxy.title', 'Project proxy'),
    description: t(
      'settings.project.proxy.descriptionShort',
      'Outbound proxy for this project on this host.'
    ),
    keywords: searchKeywords(
      [
        ['settings.project.proxy.title', 'proxy', { aliases: ['socks', 'http', 'network'] }],
        ['settings.project.search.proxy', 'outbound proxy'],
        ['settings.project.search.bypass', 'bypass'],
        ['auto.components.settings.AdvancedNetworkSettingsSection.c46cdbbd4e', 'network']
      ],
      t
    )
  }
}

export function getProjectSecretProvidersSearchEntry(t: Translate): SettingsSearchEntry {
  return {
    title: t('settings.project.connectors.providersTitle', 'Secret providers'),
    description: t(
      'settings.project.connectors.providersDesc',
      'Fetch secrets from a manager instead of saving values in Orca.'
    ),
    keywords: searchKeywords(
      [
        [
          'settings.project.search.connector',
          'connector',
          { aliases: ['oidc', 'aws', '1password', 'iam'] }
        ],
        ['auto.components.settings.accounts.search.9f70aa706c', 'provider'],
        ['settings.project.search.secretsManager', 'secrets manager'],
        ['settings.browser.passwords.searchKeywords.vault', 'vault']
      ],
      t
    )
  }
}
