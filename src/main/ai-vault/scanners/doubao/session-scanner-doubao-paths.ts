import { homedir } from 'node:os'
import { join } from 'node:path'

/** Doubao keeps one login, and its session folders, per OS user under this root. The exporter
 *  (`pnpm doubao:sessions`) honours the same override, so what it writes is what the scan reads. */
export const DOUBAO_CLI_HOME =
  process.env.DOUBAO_CLI_HOME || join(homedir(), 'Library', 'Application Support', 'doubao_cli')

/** The transcript file Orca materialises beside each Doubao session folder. */
export const DOUBAO_EXPORT_FILE = 'orca-export.jsonl'

/**
 * `<cli home>/agent_mode`, the single root the scan walks for every signed-in account.
 * Sessions live at `<account>/workspace/.sessions/<id>/orca-export.jsonl`; the walk's directory
 * predicate picks that shape, so scan and delete stay off synchronous directory reads.
 */
export function doubaoAgentModeDir(cliHome: string = DOUBAO_CLI_HOME): string {
  return join(cliHome, 'agent_mode')
}

/** Directory shape of a Doubao session: `<account>/workspace/.sessions/<id>` under agent_mode. */
export function isDoubaoSessionDirectory(name: string, depth: number): boolean {
  return (
    depth === 0 ||
    depth === 3 ||
    (depth === 1 && name === 'workspace') ||
    (depth === 2 && name === '.sessions')
  )
}

/** True only for the export Orca writes inside a session folder, not any other jsonl. */
export function isDoubaoExportFile(filePath: string): boolean {
  const segments = filePath.split(/[\\/]/)
  return segments.at(-1) === DOUBAO_EXPORT_FILE && segments.at(-3) === '.sessions'
}
