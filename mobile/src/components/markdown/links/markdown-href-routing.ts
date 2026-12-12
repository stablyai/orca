import { botItemReferenceNumber } from '../../../../../src/shared/bots/bot-item-references'
import { formatFileLinkLocation } from '../../../../../src/shared/file-links/file-link-location'
import { routeNativeChatHref } from '../../../../../src/shared/native-chat/file-access/native-chat-href-routing'

export type MarkdownHrefRoute =
  | { kind: 'web'; url: string }
  | { kind: 'file'; pathText: string; pathKind?: 'literal' }
  | { kind: 'item'; number: number }
  | { kind: 'none' }

export function routeMarkdownHref(href: string): MarkdownHrefRoute {
  // An agent's link to its tracked work (`item:<n>`), as desktop chat reads it.
  const number = botItemReferenceNumber(href)
  if (number !== null) {
    return { kind: 'item', number }
  }
  const route = routeNativeChatHref(href)
  if (route.kind !== 'file') {
    return route
  }
  return {
    kind: 'file',
    pathText: route.pathKind === 'literal' ? route.pathText : formatFileLinkLocation(route),
    ...(route.pathKind ? { pathKind: route.pathKind } : {})
  }
}
