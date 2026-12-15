import { readdirSync, readFileSync, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import {
  resolveClaudeGlobalConfigFile,
  resolveClaudeGlobalConfigFileAsync
} from '../../claude/configuration/claude-folder-trust-file-async'
import { readClaudeFolderLoginAsync } from './claude-account-folder'

type FileSnapshot =
  | { kind: 'present'; contents: string }
  | { kind: 'absent'; error: unknown }
  | { kind: 'unreadable'; error: unknown }

export type ClaudeLoginBaseline = {
  stateFile: string
  state: FileSnapshot
  credentials: FileSnapshot
}

export type ClaudeInteractiveCredentialCheck =
  | { kind: 'valid' }
  | { kind: 'unreadable' }
  | {
      kind: 'missing'
      reason: 'absent' | 'no-oauth-account' | 'unchanged-credentials'
      error?: unknown
    }

function hostPathStyle(): 'win32' | 'posix' {
  return sep === '\\' ? 'win32' : 'posix'
}

function readFileSnapshotSync(filePath: string): FileSnapshot {
  try {
    return { kind: 'present', contents: readFileSync(filePath, 'utf8') }
  } catch (error) {
    return isDefinitiveAbsence(error) ? { kind: 'absent', error } : { kind: 'unreadable', error }
  }
}

async function readFileSnapshotAsync(filePath: string): Promise<FileSnapshot> {
  try {
    return { kind: 'present', contents: await readFile(filePath, 'utf8') }
  } catch (error) {
    return isDefinitiveAbsence(error) ? { kind: 'absent', error } : { kind: 'unreadable', error }
  }
}

export function captureClaudeLoginBaseline(configDirPath: string): ClaudeLoginBaseline {
  const stateFile = resolveClaudeGlobalConfigFile({
    env: { CLAUDE_CONFIG_DIR: configDirPath },
    homeDir: configDirPath,
    style: hostPathStyle(),
    stat: (filePath) => {
      try {
        return statSync(filePath, { bigint: true })
      } catch {
        return null
      }
    },
    readDirNames: (dirPath) => {
      try {
        return readdirSync(dirPath)
      } catch (error) {
        return isDefinitiveAbsence(error) ? [] : null
      }
    }
  })
  return {
    stateFile,
    state: readFileSnapshotSync(stateFile),
    credentials: readFileSnapshotSync(join(configDirPath, '.credentials.json'))
  }
}

/** Verify that a Windows interactive Claude login actually wrote new credentials before succeeding. */
export async function checkClaudeInteractiveLoginCredentials(
  configDirPath: string,
  baseline: ClaudeLoginBaseline | null
): Promise<ClaudeInteractiveCredentialCheck> {
  const stateFile = await resolveClaudeGlobalConfigFileAsync({
    env: { CLAUDE_CONFIG_DIR: configDirPath },
    homeDir: configDirPath,
    style: hostPathStyle()
  })
  const login = await readClaudeFolderLoginAsync(stateFile)
  if (!login) {
    const currentState = await readFileSnapshotAsync(stateFile)
    if (currentState.kind === 'unreadable') {
      return { kind: 'unreadable' }
    }
    return currentState.kind === 'absent'
      ? { kind: 'missing', reason: 'absent', error: currentState.error }
      : { kind: 'missing', reason: 'no-oauth-account' }
  }
  if (!baseline || baseline.state.kind !== 'present') {
    return { kind: 'valid' }
  }
  const [currentState, currentCredentials] = await Promise.all([
    readFileSnapshotAsync(stateFile),
    readFileSnapshotAsync(join(configDirPath, '.credentials.json'))
  ])
  const stateChanged =
    stateFile !== baseline.stateFile ||
    currentState.kind === 'unreadable' ||
    (currentState.kind === 'present' && currentState.contents !== baseline.state.contents)
  const credentialsChanged =
    currentCredentials.kind === 'unreadable' ||
    (currentCredentials.kind === 'present' &&
      (baseline.credentials.kind !== 'present' ||
        currentCredentials.contents !== baseline.credentials.contents))
  return stateChanged || credentialsChanged
    ? { kind: 'valid' }
    : { kind: 'missing', reason: 'unchanged-credentials' }
}
