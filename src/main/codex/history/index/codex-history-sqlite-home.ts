import { lstatSync, readlinkSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { stripWin32LongPathPrefix } from '../../../../shared/file-access/windows-path-access'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { readAgentStateFileSync } from '../../configuration/agent-state-file-reader'
import {
  hasCodexSqliteHomeConfig,
  readCodexConfiguredSqliteHome
} from '../../configuration/toml/config-toml-shared-sqlite-home'

// A relative environment override belongs to the CLI's working directory, unknown to the scanner.
export function historySqliteHome(home: string, env: string | null): string | undefined {
  const path = join(home, 'config.toml')
  if (!localHistoryPath(path)) {
    return
  }
  let config = ''
  try {
    config = readAgentStateFileSync(path)
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      return
    }
  }
  const profile = readCodexConfiguredSqliteHome(config, { strict: true })
  if (!profile && hasCodexSqliteHomeConfig(config)) {
    return
  }
  if (profile && process.platform === 'win32' && /^[a-z]:(?![\\/])/i.test(profile)) {
    return
  }
  const directory = profile
    ? isAbsolute(profile)
      ? profile
      : resolve(home, profile)
    : env?.trim() || home
  return localHistoryPath(directory) ? directory : undefined
}

// A local drive can link to a sleeping WSL distro. Check parents before following each link.
export function localHistoryPath(path: string, depth = 0): boolean {
  if (process.platform !== 'win32') {
    return isAbsolute(path)
  }
  if (depth >= 8 || !/^[a-z]:[\\/]/i.test(stripWin32LongPathPrefix(path))) {
    return false
  }
  const parent = dirname(path)
  if (parent === path) {
    return true
  }
  if (!localHistoryPath(parent, depth)) {
    return false
  }
  try {
    return (
      !lstatSync(path).isSymbolicLink() ||
      localHistoryPath(resolve(parent, readlinkSync(path)), depth + 1)
    )
  } catch (error) {
    return isDefinitiveAbsence(error)
  }
}
