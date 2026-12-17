import { getSystemCodexHomePath } from '../codex/configuration/homes/codex-home-paths'
import { hasCustomCodexHomeOverride } from '../codex/configuration/homes/codex-real-home-path'
import { parseWslUncPath } from '../../shared/file-access/wsl-paths'

export function getCodexHomePath(codexHomePath?: string | null): string {
  if (codexHomePath != null) {
    return codexHomePath
  }
  const override = process.env.CODEX_HOME?.trim()
  return override && hasCustomCodexHomeOverride() ? override : getSystemCodexHomePath()
}

// Host account discovery must never wake a WSL distro through a UNC read.
export function hostCodexAccountHome(): string {
  const home = getCodexHomePath()
  return parseWslUncPath(home) ? getSystemCodexHomePath() : home
}
