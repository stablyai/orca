import { parseConversationReferenceUri } from '../../../../shared/conversation-reference'
import { defaultUrlTransform, type Options as MarkdownOptions } from 'react-markdown'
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
  // A conversation reference opens in Orca, never a browser; the chat draws it as a pill.
  if (key === 'href' && parseConversationReferenceUri(value)) {
    return value
  }
  if (key === 'src' && node?.tagName === 'img' && isTrustedCompactImageSrc(value)) {
    return value
  }
  return defaultUrlTransform(value)
}
