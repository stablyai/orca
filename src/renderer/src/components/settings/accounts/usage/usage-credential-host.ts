import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { UsageCredentialsHostOutdatedError } from '@/runtime/provider-accounts/usage/runtime-usage-credentials-client'

/** Save keys on the host whose usage poller reads them. */
export type UsageCredentialHost = {
  owner: RuntimeClientTarget
  /** Null for this computer. */
  label: string | null
}

export const LOCAL_USAGE_CREDENTIAL_HOST: UsageCredentialHost = {
  owner: { kind: 'local' },
  label: null
}

/** `unreachable` is unverifiable, not "no key": the host may well hold one. */
export type UsageCredentialAccess = 'checking' | 'ready' | 'outdated' | 'unreachable'

export function usageCredentialAccessAfterError(error: unknown): 'outdated' | 'unreachable' {
  return error instanceof UsageCredentialsHostOutdatedError ? 'outdated' : 'unreachable'
}

/**
 * hostNamed false means host.label is the inflected remote fallback, which cannot fill a
 * {{host}} slot. Callers that do not pass it keep the named copy.
 */
export function usageCredentialAccessNotice(
  host: UsageCredentialHost,
  access: UsageCredentialAccess,
  t: Translate = translate,
  hostNamed = true
): string | null {
  if (host.label === null) {
    return null
  }
  if (!hostNamed) {
    return unnamedHostAccessNotice(access, t)
  }
  if (access === 'checking') {
    return t('auto.components.settings.usageCredentialHost.checking', 'Checking {{host}}…', {
      host: host.label
    })
  }
  if (access === 'outdated') {
    return t(
      'auto.components.settings.usageCredentialHost.outdated',
      'Update Orca on {{host}} to save this key there.',
      { host: host.label }
    )
  }
  if (access === 'unreachable') {
    return t(
      'auto.components.settings.usageCredentialHost.unreachable',
      'Could not reach {{host}}, so whether a key is saved there is unknown.',
      { host: host.label }
    )
  }
  return null
}

function unnamedHostAccessNotice(access: UsageCredentialAccess, t: Translate): string | null {
  if (access === 'checking') {
    return t(
      'auto.components.settings.usageCredentialHost.checkingNoName',
      'Checking the remote server…'
    )
  }
  if (access === 'outdated') {
    return t(
      'auto.components.settings.usageCredentialHost.outdatedNoName',
      'Update Orca on the remote server to save this key there.'
    )
  }
  if (access === 'unreachable') {
    return t(
      'auto.components.settings.usageCredentialHost.unreachableNoName',
      'Could not reach the remote server, so whether a key is saved there is unknown.'
    )
  }
  return null
}

/** A remote host's saved key it cannot use: sealed by its other Orca app, or just unreadable. */
export function usageCredentialUnreadableNotice(
  host: UsageCredentialHost,
  unreadable: 'sealed-elsewhere' | 'unreadable' | undefined,
  t: Translate = translate,
  hostNamed = true
): string | null {
  if (host.label === null || unreadable === undefined) {
    return null
  }
  if (!hostNamed) {
    return unreadable === 'sealed-elsewhere'
      ? t(
          'auto.components.settings.usageCredentialHost.sealedElsewhereForgettableNoName',
          'Saved by another Orca app on the remote server, which this one cannot read. Change it in that app, or forget it here.'
        )
      : t(
          'auto.components.settings.usageCredentialHost.unreadableKeyNoName',
          'Orca on the remote server cannot read the saved key. Replace it or forget it.'
        )
  }
  return unreadable === 'sealed-elsewhere'
    ? t(
        'auto.components.settings.usageCredentialHost.sealedElsewhereForgettable',
        'Saved by another Orca app on {{host}}, which this one cannot read. Change it in that app, or forget it here.',
        { host: host.label }
      )
    : t(
        'auto.components.settings.usageCredentialHost.unreadableKey',
        'Orca on {{host}} cannot read the saved key. Replace it or forget it.',
        { host: host.label }
      )
}

/** Only the app that sealed a key can read and replace it. */
export function usageCredentialSealedElsewhere(
  host: UsageCredentialHost,
  unreadable: 'sealed-elsewhere' | 'unreadable' | undefined
): boolean {
  return host.label !== null && unreadable === 'sealed-elsewhere'
}

export function usageCredentialStoredLabel(
  host: UsageCredentialHost,
  t: Translate = translate,
  hostNamed = true
): string {
  if (host.label === null) {
    return t('auto.components.settings.AccountsPane.0b8c1c7e02', 'Stored locally')
  }
  return !hostNamed
    ? t(
        'auto.components.settings.usageCredentialHost.storedOnHostNoName',
        'Stored on the remote server'
      )
    : t('auto.components.settings.usageCredentialHost.storedOnHost', 'Stored on {{host}}', {
        host: host.label
      })
}

export function zcodePlanKeyDescription(
  host: UsageCredentialHost,
  t: Translate = translate,
  hostNamed = true
): string {
  if (host.label === null) {
    return t(
      'auto.components.settings.ZcodePlanAccountsSection.keyDescription',
      'Paste the API key from the selected console’s API Keys page. Stored locally, encrypted when the OS supports it, and sent only to that site for usage refreshes.'
    )
  }
  return !hostNamed
    ? t(
        'auto.components.settings.ZcodePlanAccountsSection.keyOnHostDescriptionNoName',
        'Paste the API key from the selected console’s API Keys page. Stored on the remote server and sent from there only to that site for usage refreshes.'
      )
    : t(
        'auto.components.settings.ZcodePlanAccountsSection.keyOnHostDescription',
        'Paste the API key from the selected console’s API Keys page. Stored on {{host}} and sent from there only to that site for usage refreshes.',
        { host: host.label }
      )
}

export function deepseekKeyDescription(
  host: UsageCredentialHost,
  t: Translate = translate,
  hostNamed = true
): string {
  if (host.label === null) {
    return t(
      'auto.components.settings.DeepSeekAccountsSection.keyDescription',
      'Paste an API key from platform.deepseek.com. Stored locally, encrypted when the OS supports it, and sent only to api.deepseek.com for balance checks.'
    )
  }
  return !hostNamed
    ? t(
        'auto.components.settings.DeepSeekAccountsSection.keyOnHostDescriptionNoName',
        'Paste an API key from platform.deepseek.com. Stored on the remote server and sent from there only to api.deepseek.com for balance checks.'
      )
    : t(
        'auto.components.settings.DeepSeekAccountsSection.keyOnHostDescription',
        'Paste an API key from platform.deepseek.com. Stored on {{host}} and sent from there only to api.deepseek.com for balance checks.',
        { host: host.label }
      )
}

export function bf16KeyDescription(
  host: UsageCredentialHost,
  t: Translate = translate,
  hostNamed = true
): string {
  if (host.label === null) {
    return t(
      'auto.components.settings.Bf16AccountsSection.keyDescription',
      'Paste a bf16.ai API key. Stored locally, encrypted when the OS supports it, and sent only to api.bf16.ai for balance checks.'
    )
  }
  return !hostNamed
    ? t(
        'auto.components.settings.Bf16AccountsSection.keyOnHostDescriptionNoName',
        'Paste a bf16.ai API key. Stored on the remote server and sent from there only to api.bf16.ai for balance checks.'
      )
    : t(
        'auto.components.settings.Bf16AccountsSection.keyOnHostDescription',
        'Paste a bf16.ai API key. Stored on {{host}} and sent from there only to api.bf16.ai for balance checks.',
        { host: host.label }
      )
}
