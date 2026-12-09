import { useAppStore } from '@/store/index'
import { JiraIcon } from '@/components/icons/JiraIcon'
import { useTranslate } from '@/i18n/use-translate'
import {
  getMatchingJiraSites,
  parseJiraIssueUrl
} from '../../../../../../shared/jira/jira-issue-url'
import type { JiraSite } from '../../../../../../shared/jira/jira-types'
import { useNativeChatHoverPreview } from './use-native-chat-hover-preview'

export type JiraPeekTarget = { site: JiraSite; issueKey: string }

/** The connected site and issue a link points at, when it is a browse link of one. */
export function jiraPeekTarget(
  sites: readonly JiraSite[] | undefined,
  href: string
): JiraPeekTarget | null {
  const parsed = sites?.length ? parseJiraIssueUrl(href) : null
  const site = parsed ? getMatchingJiraSites(parsed, sites ?? [])[0] : undefined
  return parsed && site ? { site, issueKey: parsed.issueKey } : null
}

/** The issue's title and status from the Jira site Orca is connected to; no agent is involved. */
export function NativeChatJiraPeekBody({ site, issueKey }: JiraPeekTarget): React.JSX.Element {
  const t = useTranslate()
  const { state } = useNativeChatHoverPreview(
    `${site.id}:${issueKey}`,
    () => null,
    () => useAppStore.getState().lookupJiraIssueSummary(null, issueKey, site.id)
  )
  const issue = state.status === 'ready' ? state.value : null
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        <JiraIcon className="size-3.5 shrink-0" aria-hidden />
        <span className="shrink-0 font-mono">{issueKey}</span>
        {issue ? (
          <>
            <span aria-hidden>·</span>
            <span className="min-w-0 truncate">{issue.status.name}</span>
          </>
        ) : null}
      </div>
      {issue ? (
        <div className="line-clamp-3 text-sm font-semibold text-foreground">{issue.title}</div>
      ) : state.status === 'loading' ? (
        <div aria-hidden className="h-3.5 w-11/12 rounded bg-muted motion-safe:animate-pulse" />
      ) : (
        <div className="text-xs text-muted-foreground">
          {t('components.native-chat.jiraPeek.unavailable', 'No summary for this issue.')}
        </div>
      )}
    </div>
  )
}
