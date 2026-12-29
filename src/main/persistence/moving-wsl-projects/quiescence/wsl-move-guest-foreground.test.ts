import { expect, it } from 'vitest'
import { parseWslGuestPaneProcesses, wslGuestPaneShowsAgent } from './wsl-move-guest-foreground'

it('keeps the prompt usable with suspended Codex and detects foreground Codex under node', () => {
  function showsCodex(front: number, job: string): boolean {
    const rows = parseWslGuestPaneProcesses(`ORCA_PROCESS_TABLE_BEGIN
1065 (bash) S 1064 1065 1065 34821 ${front}
${job}
ORCA_PROCESS_TABLE_TAGGED
1065\t1\tpane
ORCA_PROCESS_TABLE_END`)
    return rows !== null && wslGuestPaneShowsAgent(rows, 'pane', 'codex')
  }

  expect(showsCodex(1065, '1179 (codex) T 1065 1179 1065 34821 1065')).toBe(false)
  expect(
    showsCodex(
      1178,
      `1178 (node) S 1065 1178 1065 34821 1178
1179 (codex) S 1178 1178 1065 34821 1178`
    )
  ).toBe(true)
})
