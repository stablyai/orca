import { describe, expect, it } from 'vitest'
import { summarizeProgramMemory, toolNameFromVersionedPath } from './program-memory'
import type { ProcRow } from './process-index'

const row = (pid: number, name: string | undefined, memory: number): ProcRow => ({
  pid,
  ppid: 1,
  cpu: 0,
  memory,
  name
})

describe('toolNameFromVersionedPath', () => {
  it('names a versioned build after the folder that holds its versions, on every separator', () => {
    expect(toolNameFromVersionedPath('/Users/a/.local/share/claude/versions/2.1.353')).toBe(
      'claude'
    )
    expect(toolNameFromVersionedPath('C:\\Users\\a\\AppData\\claude\\versions\\2.1.353')).toBe(
      'claude'
    )
    expect(toolNameFromVersionedPath('/opt/homebrew/bin/node')).toBeNull()
    expect(toolNameFromVersionedPath('versions/2.1.353')).toBeNull()
  })
})

describe('summarizeProgramMemory', () => {
  it('counts a session once per program however many of its processes run it, largest first', () => {
    const programs = summarizeProgramMemory([
      [row(1, 'claude', 100), row(2, 'node', 50), row(3, 'node', 250), row(4, undefined, 999)],
      [row(5, 'claude', 120), row(6, 'node', 300)],
      [row(7, 'zsh', 5)]
    ])
    expect(programs).toEqual([
      { name: 'node', processes: 3, sessions: 2, memory: 600 },
      { name: 'claude', processes: 2, sessions: 2, memory: 220 },
      { name: 'zsh', processes: 1, sessions: 1, memory: 5 }
    ])
  })
})
