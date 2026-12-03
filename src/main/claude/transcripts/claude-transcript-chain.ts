import { isClaudeConversationEntry } from './claude-conversation-fork-boundary'

export type ClaudeTranscriptTail = {
  /** The main chain from the saved leaf (exclusive) to the newest row, oldest first. */
  rows: Record<string, unknown>[]
  // The chain leaves this stretch before the saved leaf, indicating an external rewind or edit.
  rewound: boolean
}

export function parentOf(row: Record<string, unknown>): string {
  const parent = typeof row.parentUuid === 'string' ? row.parentUuid : row.logicalParentUuid
  return typeof parent === 'string' ? parent : ''
}

/** Walk parent links back from the newest row; rows on other branches and sidechains drop out. */
export function mainChain(rows: Record<string, unknown>[], leafUuid: string): ClaudeTranscriptTail {
  const byUuid = new Map<string, Record<string, unknown>>()
  let newest: Record<string, unknown> | null = null
  for (const row of rows) {
    if (
      typeof row.uuid === 'string' &&
      row.isSidechain !== true &&
      row.parent_tool_use_id == null
    ) {
      byUuid.set(row.uuid, row)
      if (isClaudeConversationEntry(row)) {
        newest = row
      }
    }
  }
  const chain: Record<string, unknown>[] = []
  let rewound = false
  for (let row = newest; row;) {
    chain.push(row)
    // Each row is visited once, so a parent loop in a damaged file ends the walk.
    byUuid.delete(String(row.uuid))
    // A compaction boundary starts a fresh chain and names the one it continues.
    const parent = parentOf(row)
    if (parent === leafUuid) {
      break
    }
    const next = byUuid.get(parent)
    if (!next) {
      rewound = true
      break
    }
    row = next
  }
  return { rows: chain.toReversed(), rewound }
}
