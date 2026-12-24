import { useContext, useMemo, type ReactNode } from 'react'
import { NativeChatGitHubPeekBody, githubPeekTarget } from './NativeChatGitHubLinkPeek'
import { NativeChatWebPeekBody } from './NativeChatWebLinkPeek'
import { NativeChatLinkPeekContext } from './native-chat-link-peek-context'
import { previewableWebUrl } from './native-chat-web-link-preview'

export function useUrlPeekBody(
  href: string | undefined,
  {
    githubFallback,
    githubFailedFallback,
    githubRouting,
    bareGitHubReference = false
  }: {
    githubFallback?: ReactNode
    githubFailedFallback?: ReactNode
    githubRouting?: 'known'
    /** Chat linked this `#123` itself, so a failure shows as one, not as a web page. */
    bareGitHubReference?: boolean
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
          otherRepoFallback={
            githubFallback ?? (github.ownRepo || bareGitHubReference ? undefined : webBody)
          }
          failedFallback={githubFailedFallback}
        />
      )
    }
    return webBody
  }, [bareGitHubReference, githubFailedFallback, githubFallback, githubRouting, href, peek])
}
