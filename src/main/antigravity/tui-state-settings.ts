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
const POSIX_SCRIPT = 'antigravity-tui-state.sh'
const WINDOWS_SCRIPT = 'antigravity-tui-state.cmd'
const getSettingsPath = (): string => join(homedir(), '.gemini', 'antigravity-cli', 'settings.json')
const getMarkerPath = (): string => getSharedManagedScriptPath('antigravity-tui-state.installed')

export const getAntigravityTuiStateScriptPath = (): string =>
  getSharedManagedScriptPath(process.platform === 'win32' ? WINDOWS_SCRIPT : POSIX_SCRIPT)

export const getAntigravityTuiStatePosixCommand = (scriptPath: string): string =>
  `/bin/sh -c ${quotePosixShell(`${HOOK_PARENT_CAPTURE}${wrapPosixHookCommand(scriptPath, {}, { stdinMayStayOpen: true, exitOutsideOrca: true })}`)}`

export const isManagedAntigravityTuiStateCommand = (command: string): boolean =>
  createManagedCommandMatcher(POSIX_SCRIPT)(command) ||
  createManagedCommandMatcher(WINDOWS_SCRIPT)(command)

const isManagedSlot = (value: unknown): boolean =>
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
): { config: Record<string, unknown>; changed: boolean; installed: boolean } {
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

export function removeManagedAntigravityTuiState(config: Record<string, unknown>): {
  config: Record<string, unknown>
  changed: boolean
} {
  let changed = false
  const next = { ...config }
  for (const key of ['title', 'statusLine'] as const) {
    if (isManagedSlot(next[key])) {
      delete next[key]
      changed = true
    }
  }
  return { config: changed ? next : config, changed }
}

async function withUnlockedCasSettings(
  settingsPath: string,
  run: (snapshot: HooksJsonSnapshot) => Promise<void>,
  options?: { shouldContinue?: () => boolean; after?: () => Promise<void> }
): Promise<void> {
  await withHooksJsonPathLock(settingsPath, async () => {
    const isSymlink = await lstat(settingsPath).then(
      (s) => s.isSymbolicLink(),
      () => false
    )
    for (let attempt = 0; !isSymlink && attempt < MAX_CAS_ATTEMPTS; attempt++) {
      if (options?.shouldContinue?.() === false) {
        break
      }
      try {
        const snapshot = await readFile(settingsPath, 'utf-8').then(
          (raw) => ({ raw, config: parseHooksJsonText(raw) }),
          (e) => ({ raw: null, config: isDefinitiveAbsence(e) ? {} : null })
        )
        await run(snapshot)
        break
      } catch (error) {
        if (!(error instanceof ConcurrentFileEditError) || attempt + 1 >= MAX_CAS_ATTEMPTS) {
          break
        }
      }
    }
    await options?.after?.()
  })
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
      ? wrapWindowsGuardedBatchHookCommand(scriptPath, { stdinMayStayOpen: true })
      : getAntigravityTuiStatePosixCommand(scriptPath)
  let scriptWritten = false
  let cancelled = false
  const keepGoing = options?.shouldContinue
  const shouldContinue = keepGoing ? () => !(cancelled ||= !keepGoing()) : undefined

  await withUnlockedCasSettings(
    settingsPath,
    async (snapshot) => {
      const optedOut = await access(markerPath).then(
        () => true,
        () => false
      )
      const result = snapshot.config
        ? applyManagedAntigravityTuiState(snapshot.config, command, { optedOut })
        : null
      if (!result?.installed) {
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
          shouldContinue
        })
      }
      // Never write the opt-out marker if installation was cancelled or writeHooksJsonAsync skipped publishing.
      if (shouldContinue?.() !== false) {
        await writeFile(markerPath, '').catch(() => undefined)
      }
    },
    { shouldContinue }
  )
}

export async function removeLocalAntigravityTuiStateSettings(): Promise<void> {
  const settingsPath = getSettingsPath()
  await withUnlockedCasSettings(
    settingsPath,
    async (snapshot) => {
      const removed =
        snapshot.config && snapshot.raw !== null
          ? removeManagedAntigravityTuiState(snapshot.config)
          : null
      if (removed?.changed) {
        await writeHooksJsonAsync(settingsPath, removed.config, { expectedRaw: snapshot.raw })
      }
    },
    { after: () => rm(getMarkerPath(), { force: true }).catch(() => undefined) }
  )
}

export async function installRemoteAntigravityTuiStateSettings(
  sftp: SFTPWrapper,
  remoteHome: string
): Promise<void> {
  const home = remoteHome.replace(/\/$/, '')
  const remoteSettingsPath = `${home}/.gemini/antigravity-cli/settings.json`
  const remoteScriptPath = `${home}/.orca/agent-hooks/${POSIX_SCRIPT}`
  const command = getAntigravityTuiStatePosixCommand(remoteScriptPath)
  try {
    let scriptWritten = false
    for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt++) {
      const snapshot = await readHooksJsonRemoteWithRaw(sftp, remoteSettingsPath)
      const result = snapshot.config
        ? applyManagedAntigravityTuiState(snapshot.config, command)
        : null
      if (!result?.installed) {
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
      if (
        !result.changed ||
        (await writeHooksJsonRemote(sftp, remoteSettingsPath, result.config, {
          computedFrom: snapshot.raw
        }))
      ) {
        return
      }
    }
  } catch {
    // Best-effort remote TUI callback: never fail primary hooks.json installation.
  }
}
