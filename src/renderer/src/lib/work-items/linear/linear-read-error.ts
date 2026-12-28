import type { LinearIssueData } from '@/store/slices/linear/linear-issue-read'
import type { LinearIssueView } from '@/store/slices/linear/linear-issue-read-lifecycle'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import {
  credentialDecryptionMessage,
  isIntegrationCredentialDecryptionError
} from '../../../../../shared/secure-storage/integration-credential-errors'
import { CLAUDE_LINEAR_ERRORS } from '#shared/linear/claude-linear-errors'
import { taskProviderErrorText } from '@/lib/work-items/task-provider-error-copy'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { isLinearIssueAttributeFilterUnsupportedError } from '@/runtime/linear/runtime-linear-client'

export function linearIssueReadError(error: unknown, t: Translate = translate): string {
  if (isIntegrationCredentialDecryptionError(error)) {
    return credentialDecryptionMessage('Linear')
  }
  if (isLinearIssueAttributeFilterUnsupportedError(error)) {
    return error.message
  }
  const detail = readIpcErrorDetail(error)
  if (Object.values<unknown>(CLAUDE_LINEAR_ERRORS).includes(detail)) {
    return taskProviderErrorText(detail)
  }
  return `${t('auto.components.TaskPage.cc8795e07c', 'Unable to load Linear issues')}. ${t('auto.store.slices.runtime.status.tryAgain', 'Try again')}.`
}

export function linearIssueViewError(view: LinearIssueView<LinearIssueData>): string | null {
  if (view.kind === 'error') {
    return linearIssueReadError(view.error)
  }
  const data = view.data
  const error = data && !Array.isArray(data) && 'errors' in data ? data.errors?.[0]?.message : null
  return error ? linearIssueReadError(error) : null
}
