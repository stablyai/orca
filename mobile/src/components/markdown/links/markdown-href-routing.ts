import { routeNativeChatHref } from '../../../../../src/shared/native-chat/file-access/native-chat-href-routing'
import { splitFilePathLineSuffix } from './markdown-file-path-detection'

export type MarkdownHrefRoute =
  | { kind: 'web'; url: string }
  | { kind: 'file'; pathText: string }
  | { kind: 'none' }

function withLineSuffix(pathText: string, line: number | null): string {
  if (line === null) {
    return pathText
  }
  // Why: the #L fragment sets the line, so a :line(:col) path suffix must not stay in the file name.
  return `${splitFilePathLineSuffix(pathText).path}:${line}`
}

export function routeMarkdownHref(href: string): MarkdownHrefRoute {
  const route = routeNativeChatHref(href)
  if (route.kind !== 'file') {
    return route
  }
  return { kind: 'file', pathText: withLineSuffix(route.pathText, route.line) }
}
