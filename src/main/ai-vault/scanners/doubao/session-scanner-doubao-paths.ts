import { homedir } from 'node:os'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

/** Doubao keeps one login, and its session folders, per OS user under this root. The exporter
 *  (`pnpm doubao:sessions`) honours the same override, so what it writes is what the scan reads. */
export const DOUBAO_CLI_HOME =
  process.env.DOUBAO_CLI_HOME || join(homedir(), 'Library', 'Application Support', 'doubao_cli')

/** The transcript file Orca materialises beside each Doubao session folder. */
export const DOUBAO_EXPORT_FILE = 'orca-export.jsonl'

/**
 * `<cli home>/agent_mode/<account>/workspace/.sessions`, one root per signed-in account.
 * Doubao stores conversation bodies on its server, so only folders holding an export have one.
 * An account that has not run a session yet has no `.sessions` folder, and is skipped.
 */
export function doubaoSessionsRootDirs(cliHome: string = DOUBAO_CLI_HOME): string[] {
  const agentMode = join(cliHome, 'agent_mode')
  let accounts: string[]
  try {
    accounts = readdirSync(agentMode, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
  } catch {
    return []
  }
  return accounts
    .map((account) => join(agentMode, account, 'workspace', '.sessions'))
    .filter((sessions) => existsSync(sessions))
}
