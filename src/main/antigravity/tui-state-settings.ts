import { lstat, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { SFTPWrapper } from 'ssh2'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import { quotePosixShell } from '../../shared/shell/launch/shell-argument-quoting'
import { createManagedCommandMatcher } from '../agent-hooks/installation/commands/managed-hook-command-matching'
import { wrapPosixHookCommand } from '../agent-hooks/installation/commands/posix-hook-command'
import {
  shouldRepairOrphanedWindowsHookCommand,
  wrapWindowsGuardedBatchHookCommand
} from '../agent-hooks/installation/commands/windows-guarded-cmd-hook-command'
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
import {
  restoreManagedScript,
  scriptStillExists
} from '../agent-hooks/installation/scripts/managed-hook-script-refresh'
import { writeManagedScriptRemote } from '../agent-hooks/installation/scripts/managed-script-write-remote'
import { ConcurrentFileEditError } from '../filesystem/concurrent-file-edit-guard'
import { getAntigravityTuiStateScript } from './tui-state-script'

export { getAntigravityTuiStateScript } from './tui-state-script'

const MAX_CAS_ATTEMPTS = 3
const POSIX_SCRIPT = 'antigravity-tui-state.sh'
const WINDOWS_SCRIPT = 'antigravity-tui-state.cmd'
export const ANTIGRAVITY_TUI_STATE_SCRIPT_NAMES = [POSIX_SCRIPT, WINDOWS_SCRIPT] as const
const getSettingsPath = (): string => join(homedir(), '.gemini', 'antigravity-cli', 'settings.json')
const getMarkerPath = (): string => getSharedManagedScriptPath('antigravity-tui-state.installed')

export const getAntigravityTuiStateScriptPath = (): string =>
  getSharedManagedScriptPath(process.platform === 'win32' ? WINDOWS_SCRIPT : POSIX_SCRIPT)

export const getAntigravityTuiStatePosixCommand = (scriptPath: string): string =>
  `/bin/sh -c ${quotePosixShell(`${HOOK_PARENT_CAPTURE}${wrapPosixHookCommand(scriptPath, {}, { stdinMayStayOpen: true, exitOutsideOrca: true })}`)}`

const getAntigravityTuiStateWindowsCommand = (scriptPath: string): string =>
  wrapWindowsGuardedBatchHookCommand(scriptPath, { stdinMayStayOpen: true })

export const isManagedAntigravityTuiStateCommand = (command: string): boolean =>
  createManagedCommandMatcher(POSIX_SCRIPT)(command) ||
  createManagedCommandMatcher(WINDOWS_SCRIPT)(command)

const isManagedSlot = (value: unknown): value is Record<string, unknown> & { command: string } =>
  isPlainObject(value) &&
  typeof value.command === 'string' &&
  isManagedAntigravityTuiStateCommand(value.command)

const matchesEntry = (value: unknown, expected: Readonly<Record<string, unknown>>): boolean =>
  isPlainObject(value) &&
  Object.keys(value).length === Object.keys(expected).length &&
  Object.entries(expected).every(([k, v]) => value[k] === v)

/** Prefer `title` (silent on empty stdout) and fall back to stacked `statusLine` when user owns `title`. */
export function applyManagedAntigravityTuiState(
  config: Record<string, unknown>,
  command: string,
  options: { optedOut?: boolean } = {}
) {
  const slots = [
    ['title', { type: 'command', command }],
    ['statusLine', { type: 'command', command, stack_with_default: true }]
  ] as const
  const target =
    slots.find(([k]) => isManagedSlot(config[k])) ??
    (!options.optedOut ? slots.find(([k]) => config[k] === undefined) : undefined)
  if (!target) {
    return { config, changed: false, installed: false }
  }
  const [key, entry] = target
  const same = matchesEntry(config[key], entry)
  return { config: same ? config : { ...config, [key]: entry }, changed: !same, installed: true }
}

export function removeManagedAntigravityTuiState(config: Record<string, unknown>) {
  const keys = (['title', 'statusLine'] as const).filter((k) => isManagedSlot(config[k]))
  if (keys.length === 0) {
    return { config, changed: false }
  }
  const next = { ...config }
  keys.forEach((key) => delete next[key])
  return { config: next, changed: true }
}

async function withUnlockedCasSettings(
  settingsPath: string,
  run: (snapshot: HooksJsonSnapshot) => Promise<void>,
  options?: { shouldContinue?: () => boolean; after?: () => Promise<void>; rethrowErrors?: boolean }
): Promise<void> {
  await withHooksJsonPathLock(settingsPath, async () => {
    for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt++) {
      if (options?.shouldContinue?.() === false) {
        break
      }
      if ((await lstat(settingsPath).catch(() => null))?.isSymbolicLink()) {
        if (options?.rethrowErrors) {
          throw new Error(`Refusing to modify symlinked settings: ${settingsPath}`)
        }
        return
      }
      try {
        const snapshot = await readFile(settingsPath, 'utf-8').then(
          (raw) => ({ raw, config: parseHooksJsonText(raw) }),
          (e) => {
            if (!isDefinitiveAbsence(e) && options?.rethrowErrors) {
              throw e
            }
            return { raw: null, config: isDefinitiveAbsence(e) ? {} : null }
          }
        )
        await run(snapshot)
        break
      } catch (error) {
        if (!(error instanceof ConcurrentFileEditError) || attempt + 1 >= MAX_CAS_ATTEMPTS) {
          if (options?.rethrowErrors) {
            throw error
          }
          break
        }
      }
    }
    await options?.after?.()
  })
}

const latchContinue = (keepGoing?: () => boolean): (() => boolean) | undefined => {
  if (!keepGoing) {
    return undefined
  }
  let cancelled = false
  return () => !(cancelled ||= !keepGoing())
}

export async function installLocalAntigravityTuiStateSettings(options?: {
  runtimePath?: string
  shouldContinue?: () => boolean
}): Promise<void> {
  const settingsPath = getSettingsPath()
  const scriptPath = getAntigravityTuiStateScriptPath()
  const markerPath = getMarkerPath()
  const command =
    process.platform === 'win32'
      ? getAntigravityTuiStateWindowsCommand(scriptPath)
      : getAntigravityTuiStatePosixCommand(scriptPath)
  let scriptWritten = false
  const shouldContinue = latchContinue(options?.shouldContinue)

  await withUnlockedCasSettings(
    settingsPath,
    async ({ config, raw }) => {
      const optedOut = (await lstat(markerPath).catch(() => null)) !== null
      const result = config ? applyManagedAntigravityTuiState(config, command, { optedOut }) : null
      if (!result?.installed) {
        return
      }
      if (!scriptWritten) {
        const script = getAntigravityTuiStateScript('local', options?.runtimePath)
        await restoreManagedScript(scriptPath, script)
        scriptWritten = true
      }
      if (result.changed) {
        await writeHooksJsonAsync(settingsPath, result.config, { expectedRaw: raw, shouldContinue })
      }
      if (shouldContinue?.() !== false) {
        await writeFile(markerPath, '').catch(() => undefined)
      }
    },
    { shouldContinue }
  )
}

export async function refreshLocalAntigravityTuiStateSettings(options?: {
  settingsPath?: string
  scriptPath?: string
  shouldContinue?: () => boolean
}): Promise<void> {
  if (process.platform !== 'win32') {
    return
  }
  const settingsPath = options?.settingsPath ?? getSettingsPath()
  const scriptPath = options?.scriptPath ?? getAntigravityTuiStateScriptPath()
  const command = getAntigravityTuiStateWindowsCommand(scriptPath)
  let scriptPresent: boolean | undefined
  const shouldContinue = latchContinue(options?.shouldContinue)

  await withUnlockedCasSettings(
    settingsPath,
    async ({ config, raw }) => {
      if (!config || raw === null) {
        return
      }
      let next: Record<string, unknown> | null = null
      for (const key of ['title', 'statusLine'] as const) {
        const slot = config[key]
        if (!isManagedSlot(slot) || slot.command === command) {
          continue
        }
        scriptPresent ??= await scriptStillExists(scriptPath)
        if (!scriptPresent && !shouldRepairOrphanedWindowsHookCommand(slot.command)) {
          continue
        }
        next ??= { ...config }
        next[key] = { ...slot, command }
      }
      if (next !== null) {
        await writeHooksJsonAsync(settingsPath, next, { expectedRaw: raw, shouldContinue })
      }
    },
    { shouldContinue }
  )
}

export async function removeLocalAntigravityTuiStateSettings(
  settingsPath = getSettingsPath(),
  markerPath = getMarkerPath()
) {
  await withUnlockedCasSettings(
    settingsPath,
    async ({ config, raw }) => {
      const removed = config && raw !== null ? removeManagedAntigravityTuiState(config) : null
      if (removed?.changed) {
        await writeHooksJsonAsync(settingsPath, removed.config, { expectedRaw: raw })
      }
    },
    { after: () => rm(markerPath, { force: true }).catch(() => undefined), rethrowErrors: true }
  )
}

export async function installRemoteAntigravityTuiStateSettings(sftp: SFTPWrapper, homeDir: string) {
  const home = homeDir.replace(/\/$/, '')
  const settingsPath = `${home}/.gemini/antigravity-cli/settings.json`
  const scriptPath = `${home}/.orca/agent-hooks/${POSIX_SCRIPT}`
  const command = getAntigravityTuiStatePosixCommand(scriptPath)
  try {
    let scriptWritten = false
    for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt++) {
      const { config, raw } = await readHooksJsonRemoteWithRaw(sftp, settingsPath)
      const result = config ? applyManagedAntigravityTuiState(config, command) : null
      if (!result?.installed) {
        return
      }
      if (!scriptWritten) {
        await writeManagedScriptRemote(sftp, scriptPath, getAntigravityTuiStateScript('posix'))
        scriptWritten = true
      }
      if (
        !result.changed ||
        (await writeHooksJsonRemote(sftp, settingsPath, result.config, { computedFrom: raw }))
      ) {
        return
      }
    }
  } catch {
    // Best-effort remote TUI callback: never fail primary hooks.json installation.
  }
}
