import type { Position } from 'unist'

/** A quote's Markdown without its `>` markers, as "Copy message" copies Markdown. */
export function nativeChatBlockquoteCopyText(
  source: string,
  position: Position | undefined
): string {
  const start = position?.start.offset
  const end = position?.end.offset
  if (start === undefined || end === undefined) {
    return ''
  }
  return source
    .slice(start, end)
    .split('\n')
    .map((line) => line.replace(/^[ \t]*> ?/, ''))
    .join('\n')
    .trimEnd()
}
