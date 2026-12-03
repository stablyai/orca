import {
  createTomlLineScanState,
  getTomlTableHeader,
  isTomlStructuralLine,
  updateTomlLineScanState
} from '../../configuration/toml/config-toml-line-scan'
import { parseTomlTableHeaderPath } from '../../configuration/toml/config-toml-key-path'
import { isCompleteTomlTableHeader } from '../../configuration/toml/config-toml-syntax'
import type { HookTrustBlockRange } from './config-toml-hook-trust-blocks'

export type HookTrustBlockScan = {
  blocks: (HookTrustBlockRange & { key: string })[]
  /** True when root assignments or populated [hooks]/[hooks.state] tables may hold inline/dotted approvals. */
  hasInlineOrDottedHooksCandidate: boolean
}

export function scanHookTrustBlocks(content: string): HookTrustBlockScan {
  const blocks: (HookTrustBlockRange & { key: string })[] = []
  let openBlock: (HookTrustBlockRange & { key: string }) | null = null
  let hasInlineOrDottedHooksCandidate = false
  let seenTableHeader = false
  let inHooksParentTable = false
  let cursor = 0
  let scanState = createTomlLineScanState()
  while (cursor < content.length) {
    const newlineIndex = content.indexOf('\n', cursor)
    const lineEnd = newlineIndex === -1 ? content.length : newlineIndex
    const effectiveEnd =
      lineEnd > cursor && content.charCodeAt(lineEnd - 1) === 13 ? lineEnd - 1 : lineEnd
    const lineStart =
      cursor === 0 && effectiveEnd > 0 && content.charCodeAt(0) === 0xfeff ? 1 : cursor
    const nextCursor = newlineIndex === -1 ? content.length : newlineIndex + 1

    let firstNonWs = lineStart
    while (
      firstNonWs < effectiveEnd &&
      (content.charCodeAt(firstNonWs) === 32 || content.charCodeAt(firstNonWs) === 9)
    ) {
      firstNonWs += 1
    }

    if (isTomlStructuralLine(scanState) && firstNonWs < effectiveEnd) {
      const firstChar = content.charCodeAt(firstNonWs)
      if (firstChar === 91) {
        const trimmedLine = content.slice(firstNonWs, effectiveEnd)
        if (isCompleteTomlTableHeader(trimmedLine)) {
          seenTableHeader = true
          inHooksParentTable = false
          if (openBlock !== null) {
            openBlock.end = cursor
            openBlock = null
          }
          const afterBracket = firstNonWs + 1
          if (afterBracket < effectiveEnd && content.charCodeAt(afterBracket) !== 91) {
            let segStart = afterBracket
            while (
              segStart < effectiveEnd &&
              (content.charCodeAt(segStart) === 32 || content.charCodeAt(segStart) === 9)
            ) {
              segStart += 1
            }
            const segChar = segStart < effectiveEnd ? content.charCodeAt(segStart) : -1
            if (segChar === 104 || segChar === 34 || segChar === 39) {
              const header = getTomlTableHeader(trimmedLine)
              const table = header === null ? null : parseTomlTableHeaderPath(header)
              if (table && !table.isArray && table.segments[0] === 'hooks') {
                if (table.segments.length === 3 && table.segments[1] === 'state') {
                  openBlock = {
                    key: table.segments[2]!,
                    start: cursor,
                    headerLineEnd: effectiveEnd,
                    contentStart: nextCursor,
                    end: content.length
                  }
                  blocks.push(openBlock)
                  cursor = nextCursor
                  continue
                }
                if (
                  table.segments.length === 1 ||
                  (table.segments.length === 2 && table.segments[1] === 'state')
                ) {
                  inHooksParentTable = true
                } else if (table.segments[1] === 'state') {
                  hasInlineOrDottedHooksCandidate = true
                }
              }
            }
          }
        }
      } else if (firstChar !== 35 && !hasInlineOrDottedHooksCandidate) {
        if (
          inHooksParentTable ||
          (!seenTableHeader && (firstChar === 104 || firstChar === 34 || firstChar === 39))
        ) {
          hasInlineOrDottedHooksCandidate = true
        }
      }
    }

    scanState = updateTomlLineScanState(scanState, content, firstNonWs, effectiveEnd)
    cursor = nextCursor
  }
  return { blocks, hasInlineOrDottedHooksCandidate }
}
