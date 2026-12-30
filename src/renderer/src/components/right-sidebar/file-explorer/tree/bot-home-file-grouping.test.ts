import { describe, expect, it } from 'vitest'
import type { TreeNode } from '@/lib/files/explorer/file-explorer-types'
import {
  orderBotHomeTopLevelChildren,
  summarizeBotHomeTopLevelEntries
} from './bot-home-file-grouping'

function makeNode(name: string, isDirectory = false): TreeNode {
  return {
    name,
    path: `/home/bot/${name}`,
    relativePath: name,
    isDirectory,
    isSymlink: false,
    depth: 0
  }
}

describe('bot-home-file-grouping', () => {
  it('groups built-in home and pinned entries above other entries while preserving relative order', () => {
    const entries = [
      makeNode('memory', true),
      makeNode('scratch-dir', true),
      makeNode('AGENTS.md'),
      makeNode('CLAUDE.md'),
      makeNode('MEMORY.md'),
      makeNode('SOUL.md'),
      makeNode('notes.txt'),
      makeNode('pinned-runbook.md'),
      makeNode('tmp.log')
    ]

    const ordered = orderBotHomeTopLevelChildren(entries, ['pinned-runbook.md'])
    expect(ordered.map((node) => node.name)).toEqual([
      'memory',
      'AGENTS.md',
      'CLAUDE.md',
      'MEMORY.md',
      'SOUL.md',
      'pinned-runbook.md',
      'scratch-dir',
      'notes.txt',
      'tmp.log'
    ])

    expect(summarizeBotHomeTopLevelEntries(entries, ['pinned-runbook.md'])).toEqual({
      homeCount: 5,
      pinnedCount: 1,
      otherCount: 3
    })
  })
})
