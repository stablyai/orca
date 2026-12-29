import type { LinearIssueData } from '@/store/slices/linear/linear-issue-read'
import type { LinearIssueView } from '@/store/slices/linear/linear-issue-read-lifecycle'
import { i18n, translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import {
  LINEAR_OTHER_COPY_MESSAGE,
  linearCredentialErrorMessage
} from '../../../../../shared/secure-storage/integration-credential-errors'
import { isLinearIssueAttributeFilterUnsupportedError } from '@/runtime/linear/runtime-linear-client'

export function linearIssueReadError(error: unknown, t: Translate = translate): string {
  const credentialError = linearCredentialErrorMessage(error)
  if (credentialError) {
    return credentialError
  }
  if (isLinearIssueAttributeFilterUnsupportedError(error)) {
    return error.message
  }
  return `${t('auto.components.TaskPage.cc8795e07c', 'Unable to load Linear issues')}. ${t('auto.store.slices.runtime.status.tryAgain', 'Try again')}.`
}

/** Null while this language lacks the copy. Taking `t` makes callers re-run on a language change. */
export function linearOtherCopyBody(error: string | null, t: Translate): string | null {
  if (error !== LINEAR_OTHER_COPY_MESSAGE) {
    return null
  }
  const copy: unknown = i18n.getResource(
    i18n.language,
    'translation',
    'auto.components.TaskPage.linearLoginOtherCopyBody'
  )
  // Built-in English ships its copy inline, not as a resource.
  return i18n.language === 'en' || (typeof copy === 'string' && copy !== '')
    ? t(
        'auto.components.TaskPage.linearLoginOtherCopyBody',
        'Another copy of Orca may have saved this login. Reconnect in Settings > Integrations. That copy may lose access.'
      )
    : null
}

export function linearIssueViewError(view: LinearIssueView<LinearIssueData>): string | null {
  if (view.kind === 'error') {
    return linearIssueReadError(view.error)
  }
  const data = view.data
  const error = data && !Array.isArray(data) && 'errors' in data ? data.errors?.[0]?.message : null
  return error ? linearIssueReadError(error) : null
}
