import { homedir } from 'node:os'
import { join } from 'node:path'
import { parseWslUncPath } from '../../shared/file-access/wsl-paths'

export function getCodexHomePath(codexHomePath?: string | null): string {
  return codexHomePath ?? process.env.CODEX_HOME ?? join(homedir(), '.codex')
}

// Host account discovery must never wake a WSL distro through a UNC read.
export function hostCodexAccountHome(): string {
  const home = getCodexHomePath()
  return parseWslUncPath(home) ? join(homedir(), '.codex') : home
}
