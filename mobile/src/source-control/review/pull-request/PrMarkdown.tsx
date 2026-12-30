import { MobileMarkdown } from '../../../components/markdown/MobileMarkdown'
import { GitHubReferenceLinks } from '../../../components/markdown/links/GitHubReferenceLinks'
import { MOBILE_MARKDOWN_DOCUMENT_SCALE } from '../../../components/markdown/mobile-markdown-styles'

/** A PR body or comment: GitHub text whose bare `#123` links into the PR's own repository, as on
 *  desktop. `url` is the PR's or comment's github.com page. */
export function PrMarkdown({
  content,
  url,
  document = false
}: {
  content: string
  url: string | undefined
  /** The PR body: 14pt document text; comments stay at 13pt. */
  document?: boolean
}) {
  return (
    <GitHubReferenceLinks url={url}>
      <MobileMarkdown
        content={content}
        autoLoadRemoteImages
        textScale={document ? MOBILE_MARKDOWN_DOCUMENT_SCALE : undefined}
      />
    </GitHubReferenceLinks>
  )
}
