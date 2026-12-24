import { stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import {
  terminalOpenDocumentKind,
  terminalOpenDocumentPaths,
  type TerminalOpenTool
} from '../../shared/terminal/open-relay/terminal-open-document'

const TERMINAL_OPEN_RELAY_TIMEOUT_MS = 5_000

/**
 * Run by the `open`/`xdg-open` shim in the background, beside the real command, so a paired phone can
 * preview what the terminal opened. Silent and always exit 0: the real command's result is all the user sees.
 */
export async function runTerminalOpenRelay(argv: readonly string[]): Promise<void> {
  const [tool, ...openArgv] = argv
  const paneKey = process.env.ORCA_PANE_KEY
  if ((tool !== 'open' && tool !== 'xdg-open') || !paneKey) {
    return
  }
  const paths: string[] = []
  for (const path of terminalOpenDocumentPaths(tool satisfies TerminalOpenTool, openArgv)) {
    const absolute = resolve(process.cwd(), path)
    if (terminalOpenDocumentKind(absolute) && (await stat(absolute).catch(() => null))?.isFile()) {
      paths.push(absolute)
    }
  }
  if (paths.length === 0) {
    return
  }
  try {
    const { RuntimeClient } = await import('../runtime/client.js')
    // The pane is on this machine, so an exported pairing code or environment must not send the call elsewhere.
    const client = new RuntimeClient(undefined, TERMINAL_OPEN_RELAY_TIMEOUT_MS, null, null)
    await client.call(
      'terminal.documentsOpened',
      { paneKey, paths },
      { timeoutMs: TERMINAL_OPEN_RELAY_TIMEOUT_MS }
    )
  } catch {
    // An older or stopped host has nothing to tell; the file still opened on this machine.
  }
}
