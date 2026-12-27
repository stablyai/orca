import {
  createTomlLineScanState,
  isTomlStructuralLine,
  updateTomlLineScanState
} from '../../configuration/toml/config-toml-line-scan'
import { normalizeCodexHookTrustLookupKey } from '../identity/codex-trust-identity'
import {
  findNextTomlTableHeader,
  isTomlContentLine,
  parseHookStateTomlHeaderKey
} from '../../configuration/toml/config-toml-syntax'

export type HookTrustBlockRange = {
  start: number
  headerLineEnd: number
  contentStart: number
  end: number
}

export function findHookTrustBlockRanges(
  content: string,
  normalizedKeys: ReadonlySet<string>
): HookTrustBlockRange[] {
  return normalizedKeys.size === 0
    ? []
    : findAllHookTrustBlocks(content).filter(({ key }) =>
        normalizedKeys.has(normalizeCodexHookTrustLookupKey(key))
      )
}

export function findAllHookTrustBlocks(content: string): (HookTrustBlockRange & { key: string })[] {
  const blocks: (HookTrustBlockRange & { key: string })[] = []
  let current: (HookTrustBlockRange & { key: string }) | null = null
  let trailingComment: number | null = null
  let cursor = 0
  let scanState = createTomlLineScanState()
  while (cursor < content.length) {
    const newlineIndex = content.indexOf('\n', cursor)
    const lineEnd = newlineIndex === -1 ? content.length : newlineIndex
    const rawLine = content.slice(cursor, lineEnd)
    const hasCr = rawLine.endsWith('\r')
    const lineWithoutCr = hasCr ? rawLine.slice(0, -1) : rawLine
    const line =
      cursor === 0 && lineWithoutCr.charCodeAt(0) === 0xfeff
        ? lineWithoutCr.slice(1)
        : lineWithoutCr
    const nextCursor = newlineIndex === -1 ? content.length : newlineIndex + 1
    if (isTomlStructuralLine(scanState)) {
      const trimmed = line.trimStart()
      if (trimmed.startsWith('[')) {
        const key = parseHookStateTomlHeaderKey(line)
        if (key !== null) {
          if (current) {
            current.end = trailingComment ?? cursor
          }
          current = {
            key,
            start: cursor,
            headerLineEnd: hasCr ? lineEnd - 1 : lineEnd,
            contentStart: nextCursor,
            end: content.length
          }
          blocks.push(current)
          trailingComment = null
          cursor = nextCursor
          continue
        }
        if (current && findNextTomlTableHeader(line) === 0) {
          current.end = trailingComment ?? cursor
          current = null
          trailingComment = null
        }
      }
    }
    if (current) {
      // Comments after an approval belong to the user, not to the approval Orca rewrites.
      if (isTomlContentLine(scanState, line)) {
        trailingComment = null
      } else if (line.trim() !== '') {
        trailingComment ??= cursor
      }
    }
    scanState = updateTomlLineScanState(scanState, line)
    cursor = nextCursor
  }
  if (current) {
    current.end = trailingComment ?? content.length
  }
  return blocks
}
