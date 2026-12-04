import { app } from 'electron'
import { advanceCnbReviewCredentialRevision } from '../host/cnb-review-credential'
import { getPluginsDataDir } from '../plugins/discovery/plugin-discovery'
import {
  PluginSecretsStore,
  pluginSecretsProtection
} from '../plugins/storage/plugin-secrets-store'
import type { CnbReviewConfiguration } from '../../shared/source-control/hosted-review/cnb-review-configuration'

function cnbVault() {
  // Reuse the installed CNB Tasks vault for existing profiles and plugin interoperability.
  return new PluginSecretsStore(getPluginsDataDir(app.getPath('userData')), 'local.cnb-tasks')
}

export function getCnbReviewToken(): string | null {
  if (pluginSecretsProtection().level !== 'os') {
    return null
  }
  const token = cnbVault().get('token')
  if (!token.ok) {
    throw new Error('Could not read CNB credentials from the OS keyring')
  }
  return token.value
}

export function getCnbReviewConfiguration(): CnbReviewConfiguration {
  const protectedStore = pluginSecretsProtection().level === 'os'
  return { protected: protectedStore, hasToken: protectedStore && !!getCnbReviewToken() }
}

export function setCnbReviewToken(input: unknown): void {
  const token = typeof input === 'string' ? input.trim() : ''
  if (input !== null && (!token || token.length > 64 * 1024 || /[\r\n]/.test(token))) {
    throw new Error('Invalid CNB access token')
  }
  if (pluginSecretsProtection().level !== 'os') {
    throw new Error('OS keyring unavailable')
  }
  const vault = cnbVault()
  try {
    if (input === null) {
      vault.delete('token')
      if (getCnbReviewToken() !== null) {
        throw new Error('Could not remove the CNB access token')
      }
    } else if (!vault.set('token', token).ok) {
      throw new Error('Could not store the CNB access token')
    }
  } finally {
    advanceCnbReviewCredentialRevision()
  }
}
