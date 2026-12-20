import { useContext, useMemo, type ReactNode } from 'react'
import { NativeChatGitHubPeekBody, githubPeekTarget } from './NativeChatGitHubLinkPeek'
import { NativeChatGitLabPeekBody } from './NativeChatGitLabLinkPeek'
import { NativeChatWebPeekBody } from './NativeChatWebLinkPeek'
import { NativeChatLinkPeekContext } from './native-chat-link-peek-context'
import { parseGitLabIssueOrMRLink } from '../../../../../../shared/new-workspace/gitlab-links'
import { previewableWebUrl } from './native-chat-web-link-preview'

export function useUrlPeekBody(
  href: string | undefined,
  {
    githubFallback,
    githubFailedFallback,
    githubRouting
  }: {
    githubFallback?: ReactNode
    githubFailedFallback?: ReactNode
    githubRouting?: 'known'
  } = {}
): ReactNode {
  const peek = useContext(NativeChatLinkPeekContext)
  return useMemo(() => {
    const { webPreviews } = peek
    const webUrl = webPreviews ? previewableWebUrl(href) : null
    const webBody = webUrl ? (
      <NativeChatWebPeekBody
        key={webUrl}
        url={webUrl}
        runtimeEnvironmentId={webPreviews?.runtimeEnvironmentId ?? null}
      />
    ) : null
    // With no chat repo on the link's host, as in a folder workspace, another repo on the chat's host
    // can still answer with its GitHub sign-in. A web page fetch can't read private repos.
    const github = href ? githubPeekTarget(peek, href) : null
    if (github) {
      const { source } = github
      return (
        <NativeChatGitHubPeekBody
          key={`${source.kind}:${source.kind === 'repo' ? source.repo.id : source.authorityKey}:${href}`}
          source={source.kind === 'routed' ? { ...source, routing: githubRouting } : source}
          link={github.link}
          otherRepoFallback={githubFallback ?? (github.ownRepo ? undefined : webBody)}
          failedFallback={githubFailedFallback}
        />
      )
    }
    const gitlab = href ? parseGitLabIssueOrMRLink(href) : null
    if (gitlab && peek.githubRoutingAuthorityKey) {
      return (
        <NativeChatGitLabPeekBody
          key={`gitlab:${peek.githubRoutingAuthorityKey}:${href}`}
          authorityKey={peek.githubRoutingAuthorityKey}
          link={gitlab}
          webBody={webBody}
        />
      )
    }
    return webBody
  }, [githubFailedFallback, githubFallback, githubRouting, href, peek])
}
