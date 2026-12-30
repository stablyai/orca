import { useMemo, type ReactNode } from 'react'
import { MobileMarkdownLinksContext } from './mobile-markdown-links-context'

const GITHUB_PAGE = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\//i

/** Links bare `#123` in the Markdown below into the repository of `url`, a github.com page. */
export function GitHubReferenceLinks({
  url,
  children
}: {
  url: string | null | undefined
  children: ReactNode
}) {
  const match = url ? GITHUB_PAGE.exec(url) : null
  const owner = match?.[1]
  const repo = match?.[2]
  const links = useMemo(
    () => ({
      fileLinks: null,
      githubRepo: owner && repo ? { owner, repo } : null,
      openItem: null
    }),
    [owner, repo]
  )
  return (
    <MobileMarkdownLinksContext.Provider value={links}>
      {children}
    </MobileMarkdownLinksContext.Provider>
  )
}
