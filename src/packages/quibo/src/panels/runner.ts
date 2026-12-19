import { constants } from 'node:fs'
import { access, readdir, realpath, stat } from 'node:fs/promises'
import { basename, extname, join, sep } from 'node:path'
import { runProcess } from '@orca/process-host'
import type { HubConfig } from '../hub/schema'
import {
  PANEL_NAME_PATTERN,
  applyPanelOverride,
  defaultPanelMeta,
  panelArgs,
  parsePanelData,
  parsePanelMeta,
  parsePanelOverrides,
  parsePanelRows,
  type PanelData,
  type PanelMeta,
  type PanelRequest,
  type PanelRows,
  type PanelVerb
} from './contract'
import { panelFailure, plainTail, type PanelOutcomeListener } from './failure'

export type PanelSource = 'hub' | 'engine'
export type PanelFile = { name: string; source: PanelSource; path: string; bash: boolean }
export type PanelEntry = PanelMeta & { source: PanelSource; error?: string }
export type PanelList = { panels: PanelEntry[]; problems: string[] }

/** The parts of a hub config that panels need; `panels` holds the workspace.json overrides. */
export type PanelHub = Pick<HubConfig, 'root' | 'engine'> & { panels?: unknown }

export type PanelRunnerOptions = {
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  timeoutsMs?: Partial<Record<PanelVerb, number>>
  /** Told how each run ended; `null` clears an earlier failure. */
  onOutcome?: PanelOutcomeListener
}

const TIMEOUTS_MS: Record<PanelVerb, number> = {
  meta: 5_000,
  rows: 15_000,
  data: 15_000,
  fetch: 60_000,
  run: 60_000
}
const MAX_OUTPUT_BYTES = 1024 * 1024
const MAX_PANELS = 100
const META_CONCURRENCY = 4

export class PanelRunError extends Error {
  constructor(
    readonly kind: 'not-found' | 'timeout' | 'output-limit' | 'failed' | 'cost',
    message: string
  ) {
    super(message)
    this.name = 'PanelRunError'
  }
}

/** The file may only be a regular one that resolves inside its own panels directory. */
async function containedFile(dir: string, entry: string): Promise<string | null> {
  try {
    const file = await realpath(join(dir, entry))
    if (!file.startsWith(dir + sep) || !(await stat(file)).isFile()) {
      return null
    }
    return file
  } catch {
    return null
  }
}

/** `<name>.sh` runs under bash; an extensionless file needs its executable bit (not on Windows). */
async function isRunnable(
  file: string,
  entry: string,
  platform: NodeJS.Platform
): Promise<boolean> {
  if (extname(entry) === '.sh') {
    return true
  }
  if (platform === 'win32') {
    return false
  }
  return access(file, constants.X_OK).then(
    () => true,
    () => false
  )
}

/** Panels by name, the hub's `panels/` winning over the engine's. */
export async function discoverPanelFiles(
  config: PanelHub,
  platform: NodeJS.Platform = process.platform
): Promise<{ files: PanelFile[]; problems: string[] }> {
  const found = new Map<string, PanelFile>()
  const problems: string[] = []
  const roots: [PanelSource, string | undefined][] = [
    ['hub', config.root],
    ['engine', config.engine]
  ]
  for (const [source, root] of roots) {
    if (!root) {
      continue
    }
    let dir: string
    let entries: string[]
    try {
      dir = await realpath(join(root, 'panels'))
      entries = (await readdir(dir)).sort()
    } catch {
      continue
    }
    for (const entry of entries) {
      const extension = extname(entry)
      const name = basename(entry, extension)
      // Leading dot or underscore marks helpers that panels source.
      if (entry.startsWith('.') || entry.startsWith('_') || !['', '.sh'].includes(extension)) {
        continue
      }
      if (!PANEL_NAME_PATTERN.test(name)) {
        problems.push(`${source} panel skipped, invalid name: ${JSON.stringify(entry)}`)
        continue
      }
      if (found.has(name)) {
        continue
      }
      const path = await containedFile(dir, entry)
      if (!path) {
        problems.push(`${source} panel skipped, not a file inside panels/: ${entry}`)
      } else if (await isRunnable(path, entry, platform)) {
        found.set(name, { name, source, path, bash: extension === '.sh' })
      } else {
        problems.push(`${source} panel skipped, not executable: ${entry}`)
      }
    }
  }
  const files = [...found.values()].sort((a, b) => a.name.localeCompare(b.name))
  if (files.length > MAX_PANELS) {
    problems.push(`only the first ${MAX_PANELS} panels are listed`)
  }
  return { files: files.slice(0, MAX_PANELS), problems }
}

const raw = (stdout: string): string => stdout

export function createPanelRunner(config: PanelHub, options: PanelRunnerOptions = {}) {
  const platform = options.platform ?? process.platform
  const env = {
    ...(options.env ?? process.env),
    FACTORY_HUB: config.root,
    ...(config.engine ? { FACTORY_ENGINE: config.engine } : {})
  }

  async function execute<T>(
    file: PanelFile,
    request: PanelRequest,
    sessionDir: string | undefined,
    parse: (stdout: string) => T
  ): Promise<T> {
    const args = panelArgs(request, sessionDir)
    // Argv only: nothing from the hub or the panel is ever read by a shell as a command line.
    const result = await runProcess({
      program: file.bash ? 'bash' : file.path,
      args: file.bash ? [file.path, ...args] : args,
      cwd: config.root,
      env,
      timeoutMs: options.timeoutsMs?.[request.verb] ?? TIMEOUTS_MS[request.verb],
      maxOutputBytes: MAX_OUTPUT_BYTES,
      killOnOutputLimit: true,
      // A script's children hold its pipes, so a timeout has to end the whole group.
      detached: platform !== 'win32',
      terminationBarrier: true
    })
    const broke = (reason: string): void =>
      options.onOutcome?.(file.name, request.verb, panelFailure(request.verb, reason, result))
    const fail = (kind: PanelRunError['kind'], reason: string, detail = ''): never => {
      broke(reason)
      throw new PanelRunError(
        kind,
        `${file.name} --${request.verb} ${reason}${detail ? `: ${detail}` : ''}`
      )
    }
    if (result.timedOut) {
      fail('timeout', 'timed out')
    }
    if (result.outputTruncated) {
      fail('output-limit', 'printed too much')
    }
    if (result.code !== 0) {
      fail('failed', `exited ${result.code ?? result.signal}`, plainTail(result.stderr, 500))
    }
    try {
      const value = parse(result.stdout)
      options.onOutcome?.(file.name, request.verb, null)
      return value
    } catch (error) {
      broke(error instanceof Error ? error.message : String(error))
      throw error
    }
  }

  /** Resolved again on every call so a swapped file is re-checked; names are never paths. */
  async function find(name: string): Promise<PanelFile> {
    const { files } = await discoverPanelFiles(config, platform)
    const file = files.find((entry) => entry.name === name)
    if (!file) {
      throw new PanelRunError('not-found', 'No such panel')
    }
    return file
  }

  async function readMeta(file: PanelFile, sessionDir?: string): Promise<PanelEntry> {
    const override = parsePanelOverrides(config).overrides.get(file.name)
    try {
      const meta = await execute(file, { verb: 'meta' }, sessionDir, (stdout) =>
        parsePanelMeta(file.name, stdout)
      )
      return { ...applyPanelOverride(meta, override), source: file.source }
    } catch (error) {
      return {
        ...applyPanelOverride(defaultPanelMeta(file.name), override),
        source: file.source,
        error: error instanceof Error ? error.message : String(error)
      }
    }
  }

  return {
    /** Every declared panel; one with a broken `--meta` is listed with its error. */
    async list(sessionDir?: string): Promise<PanelList> {
      const { files, problems } = await discoverPanelFiles(config, platform)
      const panels: PanelEntry[] = []
      for (let start = 0; start < files.length; start += META_CONCURRENCY) {
        const batch = files.slice(start, start + META_CONCURRENCY)
        panels.push(...(await Promise.all(batch.map((file) => readMeta(file, sessionDir)))))
      }
      return { panels, problems: [...problems, ...parsePanelOverrides(config).problems] }
    },
    async rows(name: string, sessionDir?: string): Promise<PanelRows> {
      return execute(await find(name), { verb: 'rows' }, sessionDir, parsePanelRows)
    },
    async data(name: string, sessionDir?: string): Promise<PanelData> {
      return execute(await find(name), { verb: 'data' }, sessionDir, parsePanelData)
    },
    /** A panel that declares a cost is only fetched when the caller says the user asked. */
    async fetch(name: string, { sessionDir, allowCost = false }: FetchOptions = {}): Promise<void> {
      const file = await find(name)
      const meta = await readMeta(file, sessionDir)
      if (!allowCost && (meta.cost || meta.error)) {
        throw new PanelRunError('cost', `${name} is not fetched without an explicit request`)
      }
      await execute(file, { verb: 'fetch' }, sessionDir, raw)
    },
    async run(name: string, key: string, row: string, sessionDir?: string): Promise<string> {
      const file = await find(name)
      const meta = await readMeta(file, sessionDir)
      const action = meta.actions?.find((entry) => entry.key === key)
      // Only what the script declared can be run.
      if (!action || (action.scope === 'row' && !row)) {
        throw new PanelRunError('failed', `${name} has no such action`)
      }
      const target = action.scope === 'row' ? row : ''
      return execute(file, { verb: 'run', key, row: target }, sessionDir, raw)
    }
  }
}

export type FetchOptions = { sessionDir?: string; allowCost?: boolean }
export type PanelRunner = ReturnType<typeof createPanelRunner>
