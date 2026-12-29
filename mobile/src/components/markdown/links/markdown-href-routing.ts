import { botItemReferenceNumber } from '../../../../../src/shared/bots/items/bot-item-references'
import { parseBotGroupPostLink } from '../../../../../src/shared/bots/groups/bot-group-post-link'
import {
  botWorkTopicOfLink,
  type BotWorkTopic
} from '../../../../../src/shared/bots/settings/bot-work-intro'
import { formatFileLinkLocation } from '../../../../../src/shared/file-links/file-link-location'
import { routeNativeChatHrefWithAnchor } from '../../../../../src/shared/native-chat/file-access/native-chat-href-routing'
import { parseTerminalFileUriDestination } from '../../../../../src/shared/terminal/links/terminal-file-uri-link'

export type MarkdownHrefRoute =
  | { kind: 'web'; url: string }
  | { kind: 'file'; pathText: string; anchor?: string }
  | { kind: 'item'; number: number }
  | { kind: 'bot-settings'; topic: BotWorkTopic }
  | { kind: 'none' }

function preserveFileUriHref(href: string): string | null {
  const trimmed = href.trim()
  const candidate = /^sandbox:\/(?!\/)/i.test(trimmed)
    ? `file://${trimmed.slice('sandbox:'.length)}`
    : trimmed
  if (!/^file:\//i.test(candidate)) {
    return null
  }
  if (parseTerminalFileUriDestination(candidate)) {
    return candidate
  }
  try {
    const normalized = new URL(candidate).href
    return parseTerminalFileUriDestination(normalized) ? normalized : null
  } catch {
    return null
  }
}

export function routeMarkdownHref(href: string, inChat = false): MarkdownHrefRoute {
  // An agent's link to its tracked work (`item:<n>`), as desktop chat reads it.
  const number = botItemReferenceNumber(href)
  if (number !== null) {
    return { kind: 'item', number }
  }
  // The one app address drawn as a link; the link handler opens its room.
  if (parseBotGroupPostLink(href)) {
    return { kind: 'web', url: href.trim() }
  }
  const topic = botWorkTopicOfLink(href)
  if (topic) {
    return { kind: 'bot-settings', topic }
  }
  // Keep local file: URIs intact so splitFilePathLineSuffix distinguishes encoded colons from :line.
  const fileUri = preserveFileUriHref(href)
  const route = routeNativeChatHrefWithAnchor(fileUri ?? href)
  if (route.kind !== 'file') {
    return fileUri ? { kind: 'file', pathText: fileUri } : route
  }
  // Keep the wrapper until the tap distinguishes a literal filename from a :line location.
  return {
    kind: 'file',
    pathText:
      fileUri ??
      (inChat && route.pathKind === 'literal' ? href.trim() : formatFileLinkLocation(route)),
    ...(route.anchor ? { anchor: route.anchor } : {})
  }
}
