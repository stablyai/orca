import { createAutomationOutputSnapshotBuffer } from '../launch/automation-launch'
import type { AutomationRunOutputSnapshot } from '#shared/automations/history/automation-run'

const TERMINAL_SNAPSHOT_LIMIT = 2_000

type TerminalReader = {
  parts: {
    queries: {
      readTerminal(handle: string, opts?: { limit?: number }): Promise<{ tail: string[] }>
    }
  }
}

/** The terminal's last lines, or none when it can't be read. */
export async function readTail(runtime: TerminalReader, handle: string): Promise<string[]> {
  try {
    return (await runtime.parts.queries.readTerminal(handle, { limit: TERMINAL_SNAPSHOT_LIMIT }))
      .tail
  } catch {
    return []
  }
}

export function snapshotOf(tail: readonly string[]): AutomationRunOutputSnapshot | null {
  const snapshotBuffer = createAutomationOutputSnapshotBuffer()
  snapshotBuffer.append(tail.join('\n'))
  return snapshotBuffer.snapshot()
}

/** Throws when the screen can't be read, so a caller saving output never mistakes that for none. */
export async function readTerminalSnapshot(
  runtime: TerminalReader,
  handle: string
): Promise<AutomationRunOutputSnapshot | null> {
  return snapshotOf(
    (await runtime.parts.queries.readTerminal(handle, { limit: TERMINAL_SNAPSHOT_LIMIT })).tail
  )
}
