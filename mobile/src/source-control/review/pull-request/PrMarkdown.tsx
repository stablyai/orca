import { MobileMarkdown } from '../../../components/markdown/MobileMarkdown'
import { GitHubReferenceLinks } from '../../../components/markdown/links/GitHubReferenceLinks'
import { stylesSheet as markdownStylesSheet } from '../../../components/markdown/mobile-markdown-styles'
import { type } from '../../../theme/mobile-theme'
import { useThemedStyles } from '../../../theme/themed-styles'

/** A PR body or comment: GitHub text whose bare `#123` links into the PR's own repository, as on
 *  desktop. `url` is the PR's or comment's github.com page. */
export function PrMarkdown({
  content,
  imageUrls,
  url,
  compact = false
}: {
  content: string
  /** Signed addresses for its private pictures, by the address in the text. */
  imageUrls?: Record<string, string>
  url: string | undefined
  /** Between lines of code: 13pt. Elsewhere it reads at the body size, as in the Comments list. */
  compact?: boolean
}) {
  const { paragraph } = useThemedStyles(markdownStylesSheet)
  const textScale = compact ? 1 : type.body.fontSize / paragraph.fontSize
  return (
    <GitHubReferenceLinks url={url}>
      <MobileMarkdown
        content={content}
        autoLoadRemoteImages
        imageUrls={imageUrls}
        textScale={textScale}
        // Leading scales with the text too, so this lands on the body role's own.
        lineSpacing={compact ? 1 : type.body.lineHeight / (paragraph.lineHeight * textScale)}
      />
    </GitHubReferenceLinks>
  )
}
