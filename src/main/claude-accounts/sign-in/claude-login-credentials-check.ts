import { readdirSync, readFileSync, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { parseJsonWithoutByteOrderMark } from '../../../shared/text/byte-order-mark'
import {
  resolveClaudeGlobalConfigFile,
  resolveClaudeGlobalConfigFileAsync
} from '../../claude/configuration/claude-folder-trust-file-async'
import { claudeStateLogin, type ClaudeFolderLogin } from './claude-account-folder'

type FileSnapshot =
  | { kind: 'present'; contents: string }
  | { kind: 'absent'; error: unknown }
  | { kind: 'unreadable'; error: unknown }

export type ClaudeLoginBaseline = {
  stateFile: string
  state: FileSnapshot
  login: ClaudeFolderLogin | null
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

function parseLoginFromStateContents(contents: string): ClaudeFolderLogin | null {
  try {
    const parsed: unknown = parseJsonWithoutByteOrderMark(contents)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return claudeStateLogin(Object.fromEntries(Object.entries(parsed)))
    }
  } catch {
    // Malformed or partial JSON has no valid oauthAccount.
  }
  return null
}

function loginChanged(before: ClaudeFolderLogin | null, after: ClaudeFolderLogin): boolean {
  return (
    before === null ||
    before.email !== after.email ||
    before.organizationUuid !== after.organizationUuid ||
    before.organizationName !== after.organizationName
  )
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
  const state = readFileSnapshotSync(stateFile)
  return {
    stateFile,
    state,
    login: state.kind === 'present' ? parseLoginFromStateContents(state.contents) : null,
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
  // Read state once directly so transient Windows locks never poison readClaudeFolderLoginAsync's cooldown cache.
  const currentState = await readFileSnapshotAsync(stateFile)
  if (currentState.kind === 'unreadable') {
    return { kind: 'unreadable' }
  }
  if (currentState.kind === 'absent') {
    return { kind: 'missing', reason: 'absent', error: currentState.error }
  }
  const currentLogin = parseLoginFromStateContents(currentState.contents)
  if (!currentLogin) {
    return { kind: 'missing', reason: 'no-oauth-account' }
  }
  if (
    !baseline ||
    baseline.state.kind !== 'present' ||
    loginChanged(baseline.login, currentLogin)
  ) {
    return { kind: 'valid' }
  }
  const currentCredentials = await readFileSnapshotAsync(join(configDirPath, '.credentials.json'))
  const credentialsChanged =
    stateFile !== baseline.stateFile ||
    currentCredentials.kind === 'unreadable' ||
    (currentCredentials.kind === 'present' &&
      (baseline.credentials.kind !== 'present' ||
        currentCredentials.contents !== baseline.credentials.contents))
  return credentialsChanged
    ? { kind: 'valid' }
    : { kind: 'missing', reason: 'unchanged-credentials' }
}
