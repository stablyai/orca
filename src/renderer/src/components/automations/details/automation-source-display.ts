import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { getExecutionHostLabel } from '../../../../../shared/execution-host/execution-host'
import type { TaskSourceContext } from '../../../../../shared/work-items/task-source-context'

export type AutomationSourceDisplay = {
  label: string
  title: string
}

export function getAutomationSourceDisplay(
  sourceContext: TaskSourceContext | null | undefined,
  hostLabelById?: ReadonlyMap<string, string>,
  t: Translate = translate
): AutomationSourceDisplay | null {
  if (!sourceContext) {
    return null
  }
  const providerLabel = getProviderLabel(sourceContext.provider)
  const hostLabel =
    hostLabelById?.get(sourceContext.hostId) ?? getExecutionHostLabel(sourceContext.hostId)
  const identityLabel = getSourceIdentityLabel(sourceContext)
  const label = [providerLabel, hostLabel, identityLabel]
    .filter((part): part is string => Boolean(part))
    .join(' · ')
  const title = [
    t('auto.components.taskSourceContextSummary.providerSourceTitle', '{{provider}} source', {
      provider: providerLabel
    }),
    t('auto.components.taskSourceContextSummary.hostTitle', 'Host: {{hosts}}', {
      hosts: hostLabel
    }),
    sourceContext.accountLabel
      ? t('auto.components.taskSourceContextSummary.accountTitle', 'Account: {{accounts}}', {
          accounts: sourceContext.accountLabel
        })
      : null,
    identityLabel
      ? t('auto.components.taskSourceContextSummary.sourceTitle', 'Source: {{source}}', {
          source: identityLabel
        })
      : null
  ]
    .filter((part): part is string => Boolean(part))
    .join(' · ')
  return { label, title }
}

function getProviderLabel(provider: TaskSourceContext['provider']): string {
  switch (provider) {
    case 'github':
      return 'GitHub'
    case 'gitlab':
      return 'GitLab'
    case 'linear':
      return 'Linear'
    case 'jira':
      return 'Jira'
    case 'gitea':
      return 'Gitea'
  }
}

function getSourceIdentityLabel(sourceContext: TaskSourceContext): string | null {
  const identity = sourceContext.providerIdentity
  if (identity) {
    switch (identity.provider) {
      case 'github':
        return `${identity.owner}/${identity.repo}`
      case 'gitlab':
        return identity.namespace && identity.project
          ? `${identity.namespace}/${identity.project}`
          : (identity.projectId ?? null)
      case 'linear':
        return identity.workspaceName ?? identity.workspaceId ?? null
      case 'jira':
        return identity.siteUrl ?? identity.siteId ?? null
      case 'gitea': {
        // Two Gitea servers can host the same owner/repo, so the server leads, like a web path.
        const server = identity.baseUrl?.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/\/+$/, '')
        const repo = identity.owner && identity.repo ? `${identity.owner}/${identity.repo}` : null
        return [server, repo].filter(Boolean).join('/') || null
      }
    }
  }
  return sourceContext.accountLabel ?? sourceContext.repoId ?? null
}
