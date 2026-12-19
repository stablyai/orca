import { lstat, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { readNodeFileWithinLimit } from '../../../shared/file-content/node-bounded-file-reader'
import { openDirectory } from '../../../shared/open-directory'
import { FISH_SNIPPET_SUFFIX } from '../../pty/shell-startup/shell-startup-env'
import {
  collectFootprintCandidates,
  HERMES_PLUGIN_PATH,
  type DirectoryProbe,
  type FileProbe
} from './local-agent-hook-footprint-candidates'
import { scanText, type LocalAgentHookFootprint } from './local-agent-hook-footprint-markers'

export type { LocalAgentHookFootprint }
export type LocalAgentHookFootprintCheckResult =
  | { footprint: 'absent'; cause: 'clean' }
  | { footprint: 'present'; cause: 'footprint_present' }
  | { footprint: 'unknown'; cause: 'footprint_unknown' | 'timeout' | 'error' }
export type LocalAgentHookFootprintOptions = {
  homeDir?: string
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  timeoutMs?: number
  signal?: AbortSignal
}
type TextScanner = (text: string) => LocalAgentHookFootprint

const MAX_CONFIG_FILE_BYTES = 1_048_576
const MAX_DIRECTORY_ENTRIES = 64
const DEFAULT_DEADLINE_MS = 2_000
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

const errorCode = (error: unknown): unknown =>
  error instanceof Error && 'code' in error ? error.code : undefined

async function firstHit<T>(
  items: Iterable<T>,
  signal: AbortSignal,
  probe: (item: T) => Promise<LocalAgentHookFootprint>
): Promise<LocalAgentHookFootprint> {
  let result: LocalAgentHookFootprint = 'absent'
  for (const item of items) {
    if (signal.aborted) {
      return 'unknown'
    }
    const next = await probe(item)
    if (signal.aborted || next === 'present') {
      return signal.aborted ? 'unknown' : 'present'
    }
    result = next === 'unknown' ? 'unknown' : result
  }
  return signal.aborted ? 'unknown' : result
}

async function checkFile(
  probe: FileProbe,
  signal: AbortSignal,
  scan: TextScanner = scanText,
  allowEmpty = false
): Promise<LocalAgentHookFootprint> {
  let isSymlink = false
  try {
    const info = await lstat(probe.path)
    if (signal.aborted || probe.presenceOnly) {
      return signal.aborted ? 'unknown' : 'present'
    }
    isSymlink = info.isSymbolicLink()
  } catch (error) {
    const absent = probe.presenceOnly ? isDefinitiveAbsence(error) : errorCode(error) === 'ENOENT'
    return absent ? 'absent' : 'unknown'
  }
  const targetPath = isSymlink ? await realpath(probe.path).catch(() => '') : probe.path
  if (signal.aborted || !targetPath) {
    return 'unknown'
  }
  let primary: LocalAgentHookFootprint = 'unknown'
  try {
    const { buffer, stats } = await readNodeFileWithinLimit(targetPath, MAX_CONFIG_FILE_BYTES, {
      regularFileOnly: true,
      signal
    })
    const valid =
      !signal.aborted &&
      buffer.length === stats.size &&
      (allowEmpty || buffer.length > 0) &&
      !buffer.includes(0)
    primary = valid ? scan(UTF8_DECODER.decode(buffer)) : 'unknown'
  } catch {}
  if (signal.aborted) {
    return 'unknown'
  }
  const isBackup = /\.bak$/i.test(probe.path)
  if (!isSymlink || primary === 'present' || scan !== scanText || isBackup) {
    return primary
  }
  const backup = await checkFile(
    { path: `${targetPath}.bak`, presenceOnly: false },
    signal,
    scan,
    allowEmpty
  )
  if (backup === 'present') {
    return 'present'
  }
  return primary === 'unknown' ? 'unknown' : backup
}

async function checkDir(
  probe: DirectoryProbe,
  signal: AbortSignal,
  scan: TextScanner = scanText,
  allowEmpty = false
): Promise<LocalAgentHookFootprint> {
  const probes: FileProbe[] = []
  let entryCount = 0
  let overflow = false
  let opened = false
  try {
    const dir = await openDirectory(probe.path)
    opened = true
    for await (const entry of dir) {
      if (signal.aborted) {
        return 'unknown'
      }
      entryCount += 1
      if (entryCount > MAX_DIRECTORY_ENTRIES) {
        overflow = true
        break
      }
      const entryPath = join(probe.path, entry.name)
      if (probe.kind === 'profiles' && (entry.isDirectory() || entry.isSymbolicLink())) {
        probes.push(
          { path: join(entryPath, HERMES_PLUGIN_PATH), presenceOnly: true },
          { path: join(entryPath, `${HERMES_PLUGIN_PATH}.bak`), presenceOnly: true },
          { path: join(entryPath, 'config.yaml'), presenceOnly: false },
          { path: join(entryPath, 'config.yaml.bak'), presenceOnly: false }
        )
      } else if (probe.kind === 'agents' && /\.json(?:\.bak)?$/i.test(entry.name)) {
        probes.push({ path: entryPath, presenceOnly: false })
      } else if (probe.kind === 'fish' && entry.name.endsWith(FISH_SNIPPET_SUFFIX)) {
        probes.push({ path: entryPath, presenceOnly: false })
      }
    }
  } catch (error) {
    return !opened && errorCode(error) === 'ENOENT' ? 'absent' : 'unknown'
  }
  const result = await firstHit(probes, signal, (file) => checkFile(file, signal, scan, allowEmpty))
  if (result === 'present') {
    return 'present'
  }
  return overflow ? 'unknown' : result
}

async function scanAccount(
  options: LocalAgentHookFootprintOptions,
  signal: AbortSignal
): Promise<LocalAgentHookFootprint> {
  // adoptLoginShellAgentHomes covers only GROK_HOME and KIRO_HOME; startup files cover unset overrides.
  const { homeDir = homedir(), env = process.env, platform = process.platform } = options
  const plan = collectFootprintCandidates(homeDir, env, platform)
  const files = await firstHit(plan.fileProbes, signal, (probe) => checkFile(probe, signal))
  if (files === 'present') {
    return 'present'
  }
  const dirs = await firstHit(plan.directoryProbes, signal, (probe) => checkDir(probe, signal))
  if (dirs === 'present') {
    return 'present'
  }
  if (signal.aborted || plan.hasInvalidOverride || files === 'unknown' || dirs === 'unknown') {
    return 'unknown'
  }
  const scanRc = (text: string): LocalAgentHookFootprint =>
    plan.unsetHomeVarPattern?.test(text) ? 'unknown' : 'absent'
  const rc = await firstHit(plan.startupFiles, signal, (probe) =>
    checkFile(probe, signal, scanRc, true)
  )
  if (signal.aborted || rc === 'unknown') {
    return 'unknown'
  }
  return firstHit(plan.fishSnippetDirs, signal, (path) =>
    checkDir({ path, kind: 'fish' }, signal, scanRc, true)
  )
}

/** Read-only check for Orca hook traces left inside local agents' own folders, preserving timeout/error causes. */
export async function readLocalAgentHookFootprintWithCause(
  options: LocalAgentHookFootprintOptions = {}
): Promise<LocalAgentHookFootprintCheckResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_DEADLINE_MS
  if (timeoutMs <= 0 || options.signal?.aborted) {
    return { footprint: 'unknown', cause: 'timeout' }
  }
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  let onExternalAbort: (() => void) | undefined
  const deadline = new Promise<LocalAgentHookFootprintCheckResult>((resolve) => {
    const expire = (): void => {
      controller.abort()
      resolve({ footprint: 'unknown', cause: 'timeout' })
    }
    onExternalAbort = expire
    options.signal?.addEventListener('abort', expire, { once: true })
    timer = setTimeout(expire, timeoutMs)
  })
  try {
    return await Promise.race([
      scanAccount(options, controller.signal).then(
        (footprint): LocalAgentHookFootprintCheckResult => {
          if (controller.signal.aborted) {
            return { footprint: 'unknown', cause: 'timeout' }
          }
          if (footprint === 'absent') {
            return { footprint: 'absent', cause: 'clean' }
          }
          if (footprint === 'present') {
            return { footprint: 'present', cause: 'footprint_present' }
          }
          return { footprint: 'unknown', cause: 'footprint_unknown' }
        },
        (): LocalAgentHookFootprintCheckResult => ({
          footprint: 'unknown',
          cause: controller.signal.aborted ? 'timeout' : 'error'
        })
      ),
      deadline
    ])
  } finally {
    clearTimeout(timer)
    if (onExternalAbort) {
      options.signal?.removeEventListener('abort', onExternalAbort)
    }
  }
}

/** Read-only check for Orca hook traces left inside local agents' own folders. */
export async function readLocalAgentHookFootprint(
  options: LocalAgentHookFootprintOptions = {}
): Promise<LocalAgentHookFootprint> {
  return (await readLocalAgentHookFootprintWithCause(options)).footprint
}
