import type { TerminalRecord } from '../inventory/mobile-terminal-records'
import { terminalRecordsEqual } from '../inventory/mobile-terminal-records'
import type { MobileSessionTab } from '../../../session/tabs/mobile-session-tabs'
import { terminalCreateCopy } from './mobile-session-terminal-create-copy'

type CreatedTerminalTab = Extract<MobileSessionTab, { type: 'terminal' }>

export function upsertCreatedTerminalRecord(
  prev: TerminalRecord[],
  handle: string,
  created: CreatedTerminalTab
): TerminalRecord[] {
  const existing = prev.find((terminal) => terminal.handle === handle)
  const createdTerminal: TerminalRecord = {
    handle,
    title: created.title || existing?.title || terminalCreateCopy.terminalTitle(),
    terminalTheme: created.terminalTheme ?? existing?.terminalTheme,
    isActive: true
  }
  if (existing) {
    const next = prev.map((terminal) =>
      terminal.handle === handle ? { ...terminal, ...createdTerminal } : terminal
    )
    return terminalRecordsEqual(prev, next) ? prev : next
  }
  return [...prev, createdTerminal]
}
