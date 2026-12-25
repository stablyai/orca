import { lstat, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { mapWithConcurrency } from '../../../shared/concurrency/map-with-concurrency'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { readNodeFileWithinLimit } from '../../../shared/file-content/node-bounded-file-reader'
import { openDirectory } from '../../../shared/open-directory'
import { FISH_SNIPPET_SUFFIX } from '../../pty/shell-startup/shell-startup-env'
import {
  collectFootprintCandidates,
  HERMES_PLUGIN_PATH,
  STARTUP_WATCHED_VARS,
  type DirectoryProbe,
  type FileProbe
} from './local-agent-hook-footprint-candidates'
import { scanText, type LocalAgentHookFootprint } from './local-agent-hook-footprint-markers'
import { createStartupAssignmentChecker } from './local-agent-hook-footprint-startup'
import type { PluginHookLocations } from './plugin-hook-directories'
import { isFileMissing } from '../../../shared/errors/errno-code'

export type { LocalAgentHookFootprint }
export type LocalAgentHookFootprintOptions = {
  launchSettings?: PluginHookLocations['launchSettings']
  homeDir?: string
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  timeoutMs?: number
  onTimeout?: () => void
}
type TextScanner = (text: string) => LocalAgentHookFootprint

const FILE_CONCURRENCY = 16
const MAX_CONFIG_FILE_BYTES = 1_048_576
const MAX_DIRECTORY_ENTRIES = 64
const DEFAULT_DEADLINE_MS = 2_000
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

async function firstHit<T>(
  items: readonly T[],
  signal: AbortSignal,
  probe: (item: T) => Promise<LocalAgentHookFootprint>,
  concurrency = 1
): Promise<LocalAgentHookFootprint> {
  const hit = Promise.withResolvers<'present'>()
  const reads = mapWithConcurrency(items, concurrency, async (item) => {
    if (signal.aborted) {
      return 'unknown'
    }
    const result = await probe(item)
    if (result === 'present') {
      hit.resolve(result)
    }
    return result
  })
  return Promise.race([
    hit.promise,
    reads.then((results): LocalAgentHookFootprint =>
      results.includes('unknown') ? 'unknown' : 'absent'
    )
  ])
}

function checkFiles(probes: FileProbe[], signal: AbortSignal, scan: TextScanner = scanText) {
  // A writer can rotate the primary into its backup while we open it.
  const read = (file: FileProbe) => checkFile(file, signal, scan)
  const groups = Map.groupBy(probes, ({ path }) => path.replace(/\.bak$/i, ''))
  return firstHit(
    [...groups.values()],
    signal,
    (files) =>
      firstHit(
        files.sort((a, b) => a.path.length - b.path.length),
        signal,
        read
      ),
    FILE_CONCURRENCY
  )
}

async function checkFile(
  probe: FileProbe,
  signal: AbortSignal,
  scan: TextScanner = scanText
): Promise<LocalAgentHookFootprint> {
  let isSymlink = false
  try {
    const info = await lstat(probe.path)
    if (signal.aborted || probe.presenceOnly) {
      return signal.aborted ? 'unknown' : 'present'
    }
    isSymlink = info.isSymbolicLink()
  } catch (error) {
    const absent = probe.presenceOnly ? isDefinitiveAbsence(error) : isFileMissing(error)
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
      (scan !== scanText || buffer.length > 0) &&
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
  const backup = await checkFile({ path: `${targetPath}.bak`, presenceOnly: false }, signal)
  return backup === 'present' ? 'present' : primary === 'unknown' ? 'unknown' : backup
}

async function checkDirExists(path: string, signal: AbortSignal): Promise<LocalAgentHookFootprint> {
  try {
    await lstat(path)
    return 'unknown'
  } catch (error) {
    return !signal.aborted && isFileMissing(error) ? 'absent' : 'unknown'
  }
}

async function checkDir(
  probe: DirectoryProbe,
  signal: AbortSignal,
  scan: TextScanner = scanText
): Promise<LocalAgentHookFootprint> {
  const probes: FileProbe[] = []
  const agentPaths = new Set<string>()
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
        agentPaths.add(entryPath)
      } else if (probe.kind === 'fish' && entry.name.endsWith(FISH_SNIPPET_SUFFIX)) {
        probes.push({ path: entryPath, presenceOnly: false })
      }
    }
    for (const path of agentPaths) {
      if (path.endsWith('.bak') && agentPaths.has(path.slice(0, -4))) {
        continue // Paired backups are checked after their primary.
      }
      probes.push({ path, presenceOnly: false })
      if (/\.json$/i.test(path) && (!overflow || agentPaths.has(`${path}.bak`))) {
        probes.push({ path: `${path}.bak`, presenceOnly: false })
      }
    }
  } catch (error) {
    return !opened && isFileMissing(error) ? 'absent' : 'unknown'
  }
  const result = await checkFiles(probes, signal, scan)
  return result === 'present' ? 'present' : overflow ? 'unknown' : result
}

const hasWatchedStartupAssignment = createStartupAssignmentChecker(STARTUP_WATCHED_VARS)
const scanStartup: TextScanner = (text) =>
  hasWatchedStartupAssignment(text) ? 'unknown' : 'absent'

async function scanAccount(
  options: LocalAgentHookFootprintOptions,
  signal: AbortSignal
): Promise<LocalAgentHookFootprint> {
  const { homeDir = homedir(), env = process.env, platform = process.platform } = options
  const plan = collectFootprintCandidates(homeDir, env, platform, options.launchSettings)
  const hooks = await firstHit(
    [
      () => checkFiles(plan.fileProbes, signal),
      () =>
        firstHit(plan.directoryProbes, signal, (probe) =>
          // Windows openDirectory buffers the full listing via readdir; stat-only keeps checks bounded.
          platform === 'win32' ? checkDirExists(probe.path, signal) : checkDir(probe, signal)
        )
    ],
    signal,
    (run) => run()
  )
  if (hooks !== 'absent' || signal.aborted || plan.hasInvalidOverride) {
    return hooks === 'present' && !signal.aborted ? 'present' : 'unknown'
  }
  const rc = await firstHit(
    plan.startupFiles,
    signal,
    (probe) => checkFile(probe, signal, scanStartup),
    FILE_CONCURRENCY
  )
  return signal.aborted || rc === 'unknown'
    ? 'unknown'
    : firstHit(plan.fishSnippetDirs, signal, (path) =>
        checkDir({ path, kind: 'fish' }, signal, scanStartup)
      )
}

/** Read-only check for Orca hook traces left inside local agents' own folders. */
export async function readLocalAgentHookFootprint(
  options: LocalAgentHookFootprintOptions = {}
): Promise<LocalAgentHookFootprint> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_DEADLINE_MS
  if (timeoutMs <= 0) {
    options.onTimeout?.()
    return 'unknown'
  }
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<'unknown'>((resolve) => {
    timer = setTimeout(() => {
      options.onTimeout?.()
      controller.abort()
      resolve('unknown')
    }, timeoutMs)
  })
  try {
    return await Promise.race([scanAccount(options, controller.signal), deadline])
  } catch {
    return 'unknown'
  } finally {
    controller.abort()
    clearTimeout(timer)
  }
}
