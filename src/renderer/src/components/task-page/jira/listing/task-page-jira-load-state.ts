import type { JiraIssue, JiraSiteError } from '#shared/jira/jira-types'
import {
  JIRA_CREDENTIAL_UNREADABLE_MESSAGE,
  JIRA_TOKEN_SCOPES_MESSAGE,
  parseJiraStatusError
} from '#shared/jira/jira-status-error'
import { isIntegrationCredentialDecryptionError } from '#shared/secure-storage/integration-credential-errors'
import { translate } from '@/i18n/i18n'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'

export type TaskPageJiraLoadError = {
  title: string
  details: string | null
  /** What to do about a refused or unreadable login, said in the empty list. */
  loginHint: string | null
}

type TaskPageJiraLoadFailureState = {
  issues: JiraIssue[]
  error: TaskPageJiraLoadError
}

function getErrorMessage(error: unknown): string {
  return (
    readIpcErrorDetail(error) ??
    translate(
      'auto.components.taskPageJiraLoadState.failedToLoadIssues',
      'Failed to load Jira issues.'
    )
  )
}

function inferErrorCode(message: string): number | null {
  if (/\bforbidden\b/i.test(message)) {
    return 403
  }
  if (/\bunauthorized\b|\bunauthenticated\b/i.test(message)) {
    return 401
  }
  if (/\btoo many requests\b|\brate limit\b/i.test(message)) {
    return 429
  }
  if (/\bservice unavailable\b/i.test(message)) {
    return 503
  }
  return null
}

function getUnreadableLoginHint(message: string): string | null {
  if (isIntegrationCredentialDecryptionError(message)) {
    return translate('jira.failedRead.unreadable', 'Approve Keychain access or reconnect Jira.')
  }
  return message.includes(JIRA_CREDENTIAL_UNREADABLE_MESSAGE)
    ? translate('jira.failedRead.unavailable', 'Try again, or reconnect Jira if this continues.')
    : null
}

function getIssueSearchErrorSummary(message: string, code: number | null): string {
  if (code === 401) {
    return translate(
      'auto.components.taskPageJiraLoadState.authFailed',
      'Jira authentication failed. Reconnect Jira in Settings, then try again.'
    )
  }
  if (code === 403) {
    return translate(
      'auto.components.taskPageJiraLoadState.accessDenied',
      'Jira denied access to this issue search. Check project permissions or try a different JQL query.'
    )
  }
  if (code === 429) {
    return translate(
      'auto.components.taskPageJiraLoadState.rateLimited',
      'Jira rate-limited this issue search. Try again in a moment.'
    )
  }
  if (code !== null && code >= 500) {
    return translate(
      'auto.components.taskPageJiraLoadState.serverError',
      'Jira had a server error while loading issues. Try again in a moment.'
    )
  }
  if (/\bjql\b|\bsyntax\b/i.test(message)) {
    return translate(
      'auto.components.taskPageJiraLoadState.jqlFailed',
      "Jira couldn't run this JQL query. Check the syntax and try again."
    )
  }
  if (/\bnetwork\b|\bfetch failed\b|\btimed? ?out\b|\beconn/i.test(message)) {
    return translate(
      'auto.components.taskPageJiraLoadState.unreachable',
      "Couldn't reach Jira. Check your connection and try again."
    )
  }
  return translate(
    'auto.components.taskPageJiraLoadState.loadFailed',
    "Couldn't load Jira issues. Try again in a moment."
  )
}

export function createTaskPageJiraLoadFailureState(error: unknown): TaskPageJiraLoadFailureState {
  const message = getErrorMessage(error)
  const status = parseJiraStatusError(message)
  const code = status?.code ?? inferErrorCode(message)
  const unreadable = getUnreadableLoginHint(message)
  // A token without the needed scope is still valid, so "reconnect" would not help.
  const scopeHint =
    code === 401 && status?.details.includes(JIRA_TOKEN_SCOPES_MESSAGE)
      ? translate('jira.failedRead.scope', 'Your Jira API token needs the read:jira-work scope.')
      : null
  const summary = unreadable ?? scopeHint ?? getIssueSearchErrorSummary(message, code)
  return {
    issues: [],
    error: {
      title:
        code === null || scopeHint
          ? summary
          : translate(
              'auto.components.taskPageJiraLoadState.errorWithCode',
              'Error {{code}}: {{summary}}',
              { code, summary }
            ),
      details: (status?.details ?? message).trim() || null,
      loginHint: unreadable ?? (code === 401 ? summary : null)
    }
  }
}

export function toJiraSiteLoadError({ message }: JiraSiteError): TaskPageJiraLoadError {
  return createTaskPageJiraLoadFailureState(new Error(message)).error
}
