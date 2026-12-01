import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'

// Parallel Orca instances must share one user-wide script path.
export function getSharedManagedScriptPath(scriptFileName: string): string {
  return join(homedir(), '.orca', 'agent-hooks', scriptFileName)
}

export function getManagedHookScriptBackupPath(
  scriptPath: string,
  content: string | Buffer
): string | null {
  const directory = dirname(scriptPath)
  if (
    typeof content !== 'string' ||
    basename(directory) !== 'agent-hooks' ||
    basename(dirname(directory)) !== '.orca'
  ) {
    return null
  }
  return `${scriptPath}.bak-${Date.now()}-${randomUUID()}`
}
