import { readRuntimeRpcErrorCode } from '../../../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'
import type { GitCommitIdentityErrorCode } from '../../../../../../shared/git/identity/git-commit-identity-error'
import type { Translate } from '@/i18n/use-translate'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'

const IDENTITY_ERROR_CODES: GitCommitIdentityErrorCode[] = [
  'git_commit_identity_invalid_input',
  'git_commit_identity_config_value_missing',
  'git_commit_identity_folder',
  'git_commit_identity_wrong_host',
  'git_commit_identity_not_root',
  'git_commit_identity_config_path',
  'git_commit_identity_config_link_changed',
  'git_commit_identity_read_failed',
  'git_commit_identity_write_failed'
]

export function repositoryGitCommitIdentityErrorCopy(
  error: unknown,
  t: Translate,
  operation: 'read' | 'write'
): string {
  const code = readRuntimeRpcErrorCode(error, IDENTITY_ERROR_CODES)
  const data = error instanceof RuntimeRpcCallError ? error.response.error.data : undefined
  const fields = typeof data === 'object' && data !== null ? data : {}
  const key =
    'key' in fields && typeof fields.key === 'string' ? fields.key : 'user.name / user.email'
  const detail = 'detail' in fields && typeof fields.detail === 'string' ? fields.detail : null

  switch (code) {
    case null:
      break
    case 'git_commit_identity_invalid_input':
      return t(
        'settings.commitIdentity.invalidInput',
        'Enter a Git name and a valid email address without control characters.'
      )
    case 'git_commit_identity_config_value_missing':
      return t(
        'settings.commitIdentity.configValueMissing',
        'Git setting {{key}} has no value. Correct the repository config before trying again.',
        { key }
      )
    case 'git_commit_identity_folder':
      return t(
        'settings.commitIdentity.gitRequired',
        'Open a Git repository to set its commit identity.'
      )
    case 'git_commit_identity_wrong_host':
      return t(
        'settings.commitIdentity.connectServer',
        'Connect to the Orca server that hosts this repository to configure its Git commit identity.'
      )
    case 'git_commit_identity_not_root':
      return t(
        'settings.commitIdentity.notRoot',
        'This project path is no longer the root of a Git repository.'
      )
    case 'git_commit_identity_config_path':
      return t(
        'settings.commitIdentity.configPath',
        'Git could not locate this repository’s config file.'
      )
    case 'git_commit_identity_config_link_changed':
      return t(
        'settings.commitIdentity.configLinkChanged',
        'The repository config link changed during the save. Try again.'
      )
    case 'git_commit_identity_read_failed':
      break
    case 'git_commit_identity_write_failed': {
      const summary = t(
        'settings.commitIdentity.saveOrConfirmFailed',
        'Could not save or confirm Git commit identity.'
      )
      return detail ? `${summary} ${detail}` : summary
    }
  }

  const summary =
    operation === 'read'
      ? t('settings.commitIdentity.readFailed', 'Could not read Git commit identity.')
      : t('settings.commitIdentity.saveFailed', 'Could not save Git commit identity')
  const diagnostic = detail ?? (error instanceof Error ? error.message : String(error))
  return diagnostic ? `${summary} ${diagnostic}` : summary
}
