import { access, lstat, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { SFTPWrapper } from 'ssh2'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import { quotePosixShell } from '../../shared/shell/launch/shell-argument-quoting'
import { createManagedCommandMatcher } from '../agent-hooks/installation/commands/managed-hook-command-matching'
import { wrapPosixHookCommand } from '../agent-hooks/installation/commands/posix-hook-command'
import { wrapWindowsGuardedBatchHookCommand } from '../agent-hooks/installation/commands/windows-guarded-cmd-hook-command'
import {
  isPlainObject,
  parseHooksJsonText,
  type HooksJsonSnapshot
} from '../agent-hooks/installation/configuration/hooks-json-read'
import {
  readHooksJsonRemoteWithRaw,
  writeHooksJsonRemote
} from '../agent-hooks/installation/configuration/hooks-json-remote'
import {
  withHooksJsonPathLock,
  writeHooksJsonAsync
} from '../agent-hooks/installation/configuration/hooks-json-write-async'
import { HOOK_PARENT_CAPTURE } from '../agent-hooks/installation/scripts/hook-process-capture'
import { getSharedManagedScriptPath } from '../agent-hooks/installation/scripts/managed-hook-script-path'
import { restoreManagedScript } from '../agent-hooks/installation/scripts/managed-hook-script-refresh'
import { writeManagedScriptRemote } from '../agent-hooks/installation/scripts/managed-script-write-remote'
import { ConcurrentFileEditError } from '../filesystem/concurrent-file-edit-guard'
import { getAntigravityTuiStateScript } from './tui-state-script'

export { getAntigravityTuiStateScript } from './tui-state-script'

const MAX_CAS_ATTEMPTS = 3
export const ANTIGRAVITY_TUI_STATE_POSIX_SCRIPT = 'antigravity-tui-state.sh'
export const ANTIGRAVITY_TUI_STATE_WINDOWS_SCRIPT = 'antigravity-tui-state.cmd'

const getSettingsPath = (): string => join(homedir(), '.gemini', 'antigravity-cli', 'settings.json')
const getMarkerPath = (): string => getSharedManagedScriptPath('antigravity-tui-state.installed')

export function getAntigravityTuiStateScriptPath(): string {
  return getSharedManagedScriptPath(
    process.platform === 'win32'
      ? ANTIGRAVITY_TUI_STATE_WINDOWS_SCRIPT
      : ANTIGRAVITY_TUI_STATE_POSIX_SCRIPT
  )
}

export function getAntigravityTuiStatePosixCommand(scriptPath: string): string {
  const cmd = wrapPosixHookCommand(
    scriptPath,
    {},
    { stdinMayStayOpen: true, exitOutsideOrca: true }
  )
  return `/bin/sh -c ${quotePosixShell(`${HOOK_PARENT_CAPTURE}${cmd}`)}`
}

export function getAntigravityTuiStateCommand(scriptPath: string): string {
  return process.platform === 'win32'
    ? wrapWindowsGuardedBatchHookCommand(scriptPath, { stdinMayStayOpen: true })
    : getAntigravityTuiStatePosixCommand(scriptPath)
}

export function isManagedAntigravityTuiStateCommand(command: string): boolean {
  return (
    createManagedCommandMatcher(ANTIGRAVITY_TUI_STATE_POSIX_SCRIPT)(command) ||
    createManagedCommandMatcher(ANTIGRAVITY_TUI_STATE_WINDOWS_SCRIPT)(command)
  )
}

function readSlotState(value: unknown): 'managed' | 'user' | 'empty' {
  if (value === undefined) {
    return 'empty'
  }
  const command = isPlainObject(value) && typeof value.command === 'string' ? value.command : null
  return command && isManagedAntigravityTuiStateCommand(command) ? 'managed' : 'user'
}

function matchesEntry(value: unknown, expected: Readonly<Record<string, unknown>>): boolean {
  const keys = Object.keys(expected)
  return (
    isPlainObject(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((k) => value[k] === expected[k])
  )
}

/** Prefer `title` (silent on empty stdout) and fall back to stacked `statusLine` when user owns `title`. */
export function applyManagedAntigravityTuiState(
  config: Record<string, unknown>,
  command: string,
  options: { optedOut?: boolean } = {}
): { config: Record<string, unknown>; changed: boolean; installed: boolean } {
  const slots: (readonly ['title' | 'statusLine', Record<string, unknown>])[] = [
    ['title', { type: 'command', command }],
    ['statusLine', { type: 'command', command, stack_with_default: true }]
  ]
  for (const [key, entry] of slots) {
    if (readSlotState(config[key]) === 'managed') {
      const same = matchesEntry(config[key], entry)
      return {
        config: same ? config : { ...config, [key]: entry },
        changed: !same,
        installed: true
      }
    }
  }
  if (!options.optedOut) {
    for (const [key, entry] of slots) {
      if (readSlotState(config[key]) === 'empty') {
        return { config: { ...config, [key]: entry }, changed: true, installed: true }
      }
    }
  }
  return { config, changed: false, installed: false }
}

export function removeManagedAntigravityTuiState(config: Record<string, unknown>): {
  config: Record<string, unknown>
  changed: boolean
} {
  let changed = false
  const next = { ...config }
  for (const key of ['title', 'statusLine'] as const) {
    if (readSlotState(next[key]) === 'managed') {
      delete next[key]
      changed = true
    }
  }
  return { config: changed ? next : config, changed }
}

const isSymlinkPath = (filePath: string): Promise<boolean> =>
  lstat(filePath).then(
    (s) => s.isSymbolicLink(),
    () => false
  )

async function retryOnCasConflict(run: () => Promise<void>): Promise<void> {
  for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt++) {
    try {
      await run()
      return
    } catch (error) {
      if (!(error instanceof ConcurrentFileEditError) || attempt + 1 >= MAX_CAS_ATTEMPTS) {
        return
      }
    }
  }
}

async function readLocalSettingsWithRaw(settingsPath: string): Promise<HooksJsonSnapshot> {
  try {
    const raw = await readFile(settingsPath, 'utf-8')
    return { raw, config: parseHooksJsonText(raw) }
  } catch (error) {
    return isDefinitiveAbsence(error) ? { raw: null, config: {} } : { raw: null, config: null }
  }
}

async function pathExistsAsync(filePath: string): Promise<boolean> {
  return access(filePath).then(
    () => true,
    () => false
  )
}

export async function installLocalAntigravityTuiStateSettings(options?: {
  runtimePath?: string
  shouldContinue?: () => boolean
}): Promise<void> {
  const settingsPath = getSettingsPath()
  if (await isSymlinkPath(settingsPath)) {
    return
  }
  const scriptPath = getAntigravityTuiStateScriptPath()
  const markerPath = getMarkerPath()
  const command = getAntigravityTuiStateCommand(scriptPath)
  let scriptWritten = false

  await retryOnCasConflict(async () => {
    if (options?.shouldContinue && !options.shouldContinue()) {
      return
    }
    const snapshot = await readLocalSettingsWithRaw(settingsPath)
    if (!snapshot.config) {
      return
    }
    const result = applyManagedAntigravityTuiState(snapshot.config, command, {
      optedOut: await pathExistsAsync(markerPath)
    })
    if (!result.installed) {
      return
    }
    if (!scriptWritten) {
      await restoreManagedScript(
        scriptPath,
        getAntigravityTuiStateScript('local', options?.runtimePath)
      )
      scriptWritten = true
    }
    if (result.changed) {
      await writeHooksJsonAsync(settingsPath, result.config, {
        expectedRaw: snapshot.raw,
        shouldContinue: options?.shouldContinue
      })
    }
    await writeFile(markerPath, '').catch(() => undefined)
  })
}

export async function removeLocalAntigravityTuiStateSettings(): Promise<void> {
  const settingsPath = getSettingsPath()
  if (!(await isSymlinkPath(settingsPath))) {
    await withHooksJsonPathLock(settingsPath, () =>
      retryOnCasConflict(async () => {
        const snapshot = await readLocalSettingsWithRaw(settingsPath)
        if (!snapshot.config || snapshot.raw === null) {
          return
        }
        const { config, changed } = removeManagedAntigravityTuiState(snapshot.config)
        if (changed) {
          await writeHooksJsonAsync(settingsPath, config, { expectedRaw: snapshot.raw })
        }
      })
    )
  }
  await rm(getMarkerPath(), { force: true }).catch(() => undefined)
}

export async function installRemoteAntigravityTuiStateSettings(
  sftp: SFTPWrapper,
  remoteHome: string
): Promise<void> {
  const home = remoteHome.replace(/\/$/, '')
  const remoteSettingsPath = `${home}/.gemini/antigravity-cli/settings.json`
  const remoteScriptPath = `${home}/.orca/agent-hooks/${ANTIGRAVITY_TUI_STATE_POSIX_SCRIPT}`
  const command = getAntigravityTuiStatePosixCommand(remoteScriptPath)
  try {
    let scriptWritten = false
    for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt++) {
      const snapshot = await readHooksJsonRemoteWithRaw(sftp, remoteSettingsPath)
      if (!snapshot.config) {
        return
      }
      const result = applyManagedAntigravityTuiState(snapshot.config, command)
      if (!result.installed) {
        return
      }
      if (!scriptWritten) {
        await writeManagedScriptRemote(
          sftp,
          remoteScriptPath,
          getAntigravityTuiStateScript('posix')
        )
        scriptWritten = true
      }
      if (!result.changed) {
        return
      }
      if (
        await writeHooksJsonRemote(sftp, remoteSettingsPath, result.config, {
          computedFrom: snapshot.raw
        })
      ) {
        return
      }
    }
  } catch {
    // Best-effort remote TUI callback: never fail primary hooks.json installation.
  }
}
