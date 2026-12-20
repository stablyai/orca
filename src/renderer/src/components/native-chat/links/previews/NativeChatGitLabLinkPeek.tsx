import type { ReactNode } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { HostAuthorityKey } from '../../../../../../shared/execution-host/host-authority'
import { GitHubPeekContent } from './NativeChatGitHubLinkPeek'
import { useGitLabPeekLookup, type GitLabLink } from './native-chat-gitlab-link-preview'

/** A GitLab issue or merge request, read with the chat host's own GitLab sign-in; what the page says
 *  about itself where no repo there uses that GitLab. */
export function NativeChatGitLabPeekBody({
  authorityKey,
  link,
  webBody
}: {
  authorityKey: HostAuthorityKey
  link: GitLabLink
  webBody: ReactNode
}): ReactNode {
  const t = useTranslate()
  const lookup = useGitLabPeekLookup(authorityKey, link)
  const { path } = link.slug
  if (!lookup) {
    return (
      webBody ?? (
        <div className="text-xs text-muted-foreground">
          {path}
          {link.type === 'mr' ? '!' : '#'}
          {link.number} ·{' '}
          {t('components.native-chat.githubPeek.unavailable', 'Preview unavailable.')}
        </div>
      )
    )
  }
  const cut = path.lastIndexOf('/')
  return (
    <GitHubPeekContent
      key={lookup.key}
      gitlab
      lookup={lookup}
      otherRepoFallback={webBody ?? undefined}
      link={{
        slug: { owner: path.slice(0, cut), repo: path.slice(cut + 1), host: link.slug.host },
        number: link.number,
        type: link.type === 'mr' ? 'pr' : 'issue'
      }}
    />
  )
}
