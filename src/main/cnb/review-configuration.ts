import { app } from 'electron'
import { getPluginsDataDir } from '../plugins/discovery/plugin-discovery'
import { PluginKvStore } from '../plugins/storage/plugin-storage-store'
import {
  PluginSecretsStore,
  pluginSecretsProtection
} from '../plugins/storage/plugin-secrets-store'
import { CNB_TASK_PLUGIN_KEY } from '../../shared/work-items/cnb-issue-page'
import {
  normalizeCnbReviewRepository,
  type CnbReviewConfiguration
} from '../../shared/source-control/hosted-review/cnb-review-configuration'

// The bundled and previously installed CNB workers use this same repository and vault.
function cnbStores() {
  const dataDir = getPluginsDataDir(app.getPath('userData'))
  return {
    repository: new PluginKvStore(dataDir, CNB_TASK_PLUGIN_KEY, 'storage.json'),
    vault: new PluginSecretsStore(dataDir, CNB_TASK_PLUGIN_KEY)
  }
}

export function getCnbReviewToken(): string | null {
  if (pluginSecretsProtection().level !== 'os') {
    return null
  }
  const token = cnbStores().vault.get('token')
  if (!token.ok) {
    throw new Error('Could not read CNB credentials from the OS keyring')
  }
  return token.value
}

export function getCnbReviewConfiguration(): CnbReviewConfiguration {
  const repo = cnbStores().repository.get('repo')
  const protectedStore = pluginSecretsProtection().level === 'os'
  return {
    repo: typeof repo === 'string' ? (normalizeCnbReviewRepository(repo) ?? '') : '',
    protected: protectedStore,
    hasToken: protectedStore && !!getCnbReviewToken()
  }
}

export function setCnbReviewRepository(input: unknown): void {
  const repo = typeof input === 'string' ? normalizeCnbReviewRepository(input) : null
  if (!repo) {
    throw new Error('Enter a CNB repository as owner/repo')
  }
  if (!cnbStores().repository.set('repo', repo).ok) {
    throw new Error('Could not save the CNB repository')
  }
}

export function setCnbReviewToken(input: unknown): void {
  const token = typeof input === 'string' ? input.trim() : ''
  if (input !== null && (!token || token.length > 64 * 1024 || /[\r\n]/.test(token))) {
    throw new Error('Invalid CNB access token')
  }
  if (pluginSecretsProtection().level !== 'os') {
    throw new Error('OS keyring unavailable')
  }
  const { vault } = cnbStores()
  if (input === null) {
    vault.delete('token')
    if (getCnbReviewToken() !== null) {
      throw new Error('Could not remove the CNB access token')
    }
  } else if (!vault.set('token', token).ok) {
    throw new Error('Could not store the CNB access token')
  }
}
