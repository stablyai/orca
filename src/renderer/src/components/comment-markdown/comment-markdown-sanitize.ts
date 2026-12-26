import { defaultUrlTransform, type Options as MarkdownOptions } from 'react-markdown'
import { parseBotGroupPostLink } from '../../../../shared/bots/groups/bot-group-post-link'
import { jiraImageReference } from '../../../../shared/jira/jira-attachment-image'

export function isTrustedCompactImageSrc(src: string | undefined): src is string {
  if (!src) {
    return false
  }
  const normalized = src.trim().toLowerCase()
  return (
    jiraImageReference(src) !== null ||
    normalized.startsWith('blob:') ||
    /^data:image\/(?:png|jpe?g|gif|webp);base64,/.test(normalized)
  )
}

type UrlTransform = NonNullable<MarkdownOptions['urlTransform']>

export const commentMarkdownUrlTransform: UrlTransform = (value, key, node) => {
  if (key === 'src' && node?.tagName === 'img' && isTrustedCompactImageSrc(value)) {
    return value
  }
  // The one app address allowed: it only opens a room and scrolls to a post.
  return key === 'href' && parseBotGroupPostLink(value) ? value : defaultUrlTransform(value)
}
