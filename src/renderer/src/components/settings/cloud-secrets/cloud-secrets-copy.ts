import type { Translate } from '@/i18n/use-translate'
import { signInAgainMessage } from '@/lib/orca-cloud/orca-sign-in-again'
import type {
  CloudSecretScope,
  CloudSecretsErrorCode
} from '../../../../../shared/cloud-secrets/cloud-secrets-wire'
import type { DotenvPasteIssue } from '../../../../../shared/cloud-secrets/dotenv-paste'

export function cloudSecretScopeLabel(scope: CloudSecretScope, t: Translate): string {
  switch (scope) {
    case 'personal':
      return t('cloudSecrets.scope.personal', 'Personal')
    // Team-wide: every project's workspaces. Stored as `org`.
    case 'org':
      return t('cloudSecrets.scope.team', 'Team')
    // One project's shared values (D4). Stored per GitHub repository as `repo`, which is the
    // project's repository while Orca Cloud projects have one.
    case 'repo':
      return t('cloudSecrets.scope.project', 'Project')
  }
}

/** Model and endpoint names are settings, not credentials, even though team values win for them too. */
export function cloudSecretKindLabel(name: string, t: Translate): string {
  return name.endsWith('_MODEL') ||
    name.endsWith('_BASE_URL') ||
    name.startsWith('CLAUDE_CODE_USE_')
    ? t('cloudSecrets.list.agentSetting', 'Agent setting')
    : t('cloudSecrets.list.agentKey', 'Agent key')
}

/** Friendly copy for a server reason or transport failure. Never quotes a value. */
export function cloudSecretsErrorCopy(
  code: CloudSecretsErrorCode | DotenvPasteIssue,
  t: Translate
): string {
  switch (code) {
    case 'not_swappable':
      return t(
        'cloudSecrets.error.notSwappable',
        'A workspace would get this key in full, so Orca doesn’t save it from here. Add it in Cloud secrets if you accept that.'
      )
    case 'desktop_key_conflict':
      return t(
        'cloudSecrets.error.desktopKeyConflict',
        'Another agent’s key is saved in your Orca account under this name. Save this one to replace it.'
      )
    case 'invalid_name':
      return t(
        'cloudSecrets.error.invalidName',
        'Use capital letters, digits and underscores, not starting with a digit.'
      )
    case 'reserved_name':
      return t(
        'cloudSecrets.error.reservedName',
        'Orca manages this variable in cloud workspaces. Pick another name.'
      )
    case 'subscription_token_refused':
      return t(
        'cloudSecrets.error.subscriptionTokenAgentAccounts',
        'This is a Claude or ChatGPT subscription token, so it can’t be saved as a secret. Set up Claude once in Settings → Agent accounts → Orca Cloud instead.'
      )
    case 'value_too_large':
      return t('cloudSecrets.error.valueTooLarge', 'Values can be up to 8 KB.')
    case 'invalid_value':
      return t('cloudSecrets.error.invalidValue', 'Enter a value.')
    case 'repo_required':
      return t('cloudSecrets.error.repoRequired', 'Choose a repository first.')
    case 'invalid_base_url':
      return t(
        'cloudSecrets.error.invalidBaseUrl',
        'Base URLs must start with https:// and point at a public host.'
      )
    case 'org_admin_required':
      return t('cloudSecrets.error.adminRequired', 'Ask an owner or admin to change this.')
    case 'no_org':
      return t('cloudSecrets.error.noOrg', 'Join or create a team to share secrets.')
    case 'secret_limit':
      return t(
        'cloudSecrets.error.limit',
        'This scope already holds 100 secrets. Delete one first.'
      )
    case 'unauthorized':
      return signInAgainMessage(t)
    case 'not_configured':
      return t('cloudSecrets.error.notConfigured', 'Orca Cloud is not available in this build.')
    case 'unavailable':
    case 'timeout':
      return t(
        'cloudSecrets.error.unavailable',
        'Couldn’t reach Orca Cloud. Nothing was changed. Try again.'
      )
    case 'syntax':
      return t('cloudSecrets.error.syntax', 'Not a NAME=value line.')
    case 'unterminated_quote':
      return t('cloudSecrets.error.unterminatedQuote', 'The closing quote is missing.')
    case 'overridden':
      return t('cloudSecrets.error.overridden', 'Set again further down; the later line is used.')
    case 'invalid_scope':
    case 'not_found':
    case 'unknown':
      return t(
        'cloudSecrets.error.unknown',
        'Something went wrong in Orca Cloud. Nothing was changed. Try again.'
      )
  }
}
