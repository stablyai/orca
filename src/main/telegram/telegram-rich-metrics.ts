// Early-exit UTF-8 byte, block, node, and nesting-depth measurement for Telegram Rich Messages.
import type { TelegramInputRichBlock, TelegramRichText } from './telegram-rich-types'

// Official Telegram Bot API Rich Message limits & serialized payload guard.
export const TELEGRAM_RICH_MAX_CHARS = 32_768
export const TELEGRAM_RICH_MAX_BLOCKS = 500
export const TELEGRAM_RICH_MAX_NESTING_DEPTH = 16
export const TELEGRAM_RICH_MAX_TEXT_NODES = TELEGRAM_RICH_MAX_CHARS * 2
export const TELEGRAM_RICH_MAX_PAYLOAD_BYTES = 128 * 1024

export type TelegramRichStats = {
  textChars: number
  blockCount: number
  maxDepth: number
}

export type TelegramRichMeasureResult =
  | { ok: true; stats: TelegramRichStats }
  | { ok: false; reason: 'exceeds_char_limit' | 'exceeds_block_limit' | 'exceeds_depth_limit' }

type BlockMeasureState = {
  textBytes: number
  nodeCount: number
  blockCount: number
  maxDepth: number
  maxBytes: number
  maxBlocks: number
  maxDepthLimit: number
  maxNodes: number
  exceeded: 'exceeds_char_limit' | 'exceeds_block_limit' | 'exceeds_depth_limit' | null
}

function addUtf8Bytes(value: string, state: BlockMeasureState): boolean {
  state.textBytes += Buffer.byteLength(value, 'utf8')
  if (state.textBytes > state.maxBytes) {
    state.exceeded = 'exceeds_char_limit'
    return false
  }
  return true
}

function walkRichText(node: TelegramRichText, state: BlockMeasureState, baseDepth: number): void {
  if (state.exceeded) {
    return
  }
  state.nodeCount += 1
  if (state.nodeCount > state.maxNodes) {
    state.exceeded = 'exceeds_char_limit'
    return
  }
  if (typeof node === 'string') {
    addUtf8Bytes(node, state)
    return
  }
  if (Array.isArray(node)) {
    for (const child of node) {
      walkRichText(child, state, baseDepth)
      if (state.exceeded) {
        return
      }
    }
    return
  }
  const nextDepth = baseDepth + 1
  if (nextDepth > state.maxDepth) {
    state.maxDepth = nextDepth
  }
  if (nextDepth > state.maxDepthLimit) {
    state.exceeded = 'exceeds_depth_limit'
    return
  }
  if (node.type === 'url' && !addUtf8Bytes(node.url, state)) {
    return
  }
  if (node.type === 'email_address' && !addUtf8Bytes(node.email_address, state)) {
    return
  }
  walkRichText(node.text, state, nextDepth)
}

function walkRichBlocks(
  blocks: readonly TelegramInputRichBlock[],
  state: BlockMeasureState,
  depth: number
): void {
  const addText = (text: TelegramRichText | undefined, baseDepth: number) => {
    if (text !== undefined) {
      walkRichText(text, state, baseDepth)
    }
  }
  for (const block of blocks) {
    if (state.exceeded) {
      return
    }
    state.blockCount += 1
    if (state.blockCount > state.maxBlocks) {
      state.exceeded = 'exceeds_block_limit'
      return
    }
    const blockDepth = depth + 1
    if (blockDepth > state.maxDepth) {
      state.maxDepth = blockDepth
    }
    if (blockDepth > state.maxDepthLimit) {
      state.exceeded = 'exceeds_depth_limit'
      return
    }
    if (
      block.type === 'paragraph' ||
      block.type === 'heading' ||
      block.type === 'pre' ||
      block.type === 'footer'
    ) {
      if (block.type === 'pre' && block.language && !addUtf8Bytes(block.language, state)) {
        return
      }
      addText(block.text, blockDepth)
    } else if (block.type === 'list') {
      for (const item of block.items) {
        state.blockCount += 1
        if (state.blockCount > state.maxBlocks) {
          state.exceeded = 'exceeds_block_limit'
          return
        }
        walkRichBlocks(item.blocks, state, blockDepth + 1)
        if (state.exceeded) {
          return
        }
      }
    } else if (block.type === 'blockquote' || block.type === 'expandable_blockquote') {
      addText(block.credit, blockDepth)
      walkRichBlocks(block.blocks, state, blockDepth)
    } else if (block.type === 'details') {
      addText(block.summary, blockDepth)
      walkRichBlocks(block.blocks, state, blockDepth)
    } else if (block.type === 'table') {
      addText(block.caption, blockDepth)
      for (const row of block.cells) {
        if (state.exceeded) {
          return
        }
        state.blockCount += 1
        if (state.blockCount > state.maxBlocks) {
          state.exceeded = 'exceeds_block_limit'
          return
        }
        for (const cell of row) {
          addText(cell.text, blockDepth + 1)
          if (state.exceeded) {
            return
          }
        }
      }
    }
  }
}

/** Measures Rich blocks with immediate early exit once any official limit or node cap is hit. */
export function measureRichBlocks(
  blocks: readonly TelegramInputRichBlock[],
  limits: {
    maxChars?: number
    maxBlocks?: number
    maxDepth?: number
    maxNodes?: number
  } = {}
): TelegramRichMeasureResult {
  const state: BlockMeasureState = {
    textBytes: 0,
    nodeCount: 0,
    blockCount: 0,
    maxDepth: 0,
    maxBytes: limits.maxChars ?? TELEGRAM_RICH_MAX_CHARS,
    maxBlocks: limits.maxBlocks ?? TELEGRAM_RICH_MAX_BLOCKS,
    maxDepthLimit: limits.maxDepth ?? TELEGRAM_RICH_MAX_NESTING_DEPTH,
    maxNodes: limits.maxNodes ?? TELEGRAM_RICH_MAX_TEXT_NODES,
    exceeded: null
  }
  walkRichBlocks(blocks, state, 0)
  if (state.exceeded) {
    return { ok: false, reason: state.exceeded }
  }
  return {
    ok: true,
    stats: { textChars: state.textBytes, blockCount: state.blockCount, maxDepth: state.maxDepth }
  }
}
