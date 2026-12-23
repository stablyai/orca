import type {
  NativeChatBlock,
  NativeChatToolCallBlock,
  NativeChatToolResultBlock
} from '../../../../../../shared/native-chat/native-chat-types'
import { isNativeChatCodemodeToolName } from '../../../../../../shared/native-chat/tools/native-chat-codemode'
import { nativeChatToolLineIdentity } from '../../../../../../shared/native-chat/tools/native-chat-tool-line-identity'
import { pairToolBlocks } from '../../../../../../shared/native-chat/tools/native-chat-tool-pairs'
import type { NativeChatToolRunAsides } from './NativeChatToolRun'

export type CodemodeRunSegment =
  | {
      kind: 'codemode'
      key: string
      call: NativeChatToolCallBlock
      result: NativeChatToolResultBlock | undefined
      lineIdentity: string
    }
  | {
      kind: 'work'
      key: string
      blocks: NativeChatBlock[]
      lineIdentity: string
    }

/** Split codemode pairs from a run so they render as cards instead of generic tool lines. */
export function partitionCodemodeRun(blocks: NativeChatBlock[]): CodemodeRunSegment[] | null {
  const pairs = pairToolBlocks(blocks)
  const resultByCall = new Map<NativeChatToolCallBlock, NativeChatToolResultBlock | undefined>()
  const ownedResults = new Set<NativeChatBlock>()
  for (const pair of pairs) {
    if (pair.call && isNativeChatCodemodeToolName(pair.call.name)) {
      resultByCall.set(pair.call, pair.result)
      if (pair.result) {
        ownedResults.add(pair.result)
      }
    }
  }
  if (resultByCall.size === 0) {
    return null
  }
  const segments: CodemodeRunSegment[] = []
  const seen = new Map<string, number>()
  let workBlocks: NativeChatBlock[] = []
  let workStart: NativeChatBlock | undefined
  const flushWork = (): void => {
    if (workBlocks.length === 0) {
      return
    }
    const lineIdentity = nativeChatToolLineIdentity(workStart!, seen)
    segments.push({
      kind: 'work',
      key: `work:${segments.length}:${lineIdentity}`,
      blocks: workBlocks,
      lineIdentity
    })
    workBlocks = []
    workStart = undefined
  }
  for (const block of blocks) {
    if (block.type === 'tool-call' && resultByCall.has(block)) {
      flushWork()
      const lineIdentity = nativeChatToolLineIdentity(block, seen)
      segments.push({
        kind: 'codemode',
        key: `codemode:${segments.length}:${lineIdentity}`,
        call: block,
        result: resultByCall.get(block),
        lineIdentity
      })
      continue
    }
    if (ownedResults.has(block)) {
      continue
    }
    workStart ??= block
    workBlocks.push(block)
  }
  flushWork()
  return segments
}

export function asidesForBlocks(
  asides: NativeChatToolRunAsides | undefined,
  blocks: readonly NativeChatBlock[],
  includeAfter: boolean
): NativeChatToolRunAsides | undefined {
  if (!asides) {
    return undefined
  }
  const set = new Set(blocks)
  const before = new Map<NativeChatBlock, readonly React.JSX.Element[]>()
  for (const [block, elements] of asides.before) {
    if (set.has(block)) {
      before.set(block, elements)
    }
  }
  const after = includeAfter ? asides.after : []
  return before.size === 0 && after.length === 0 ? undefined : { before, after }
}
