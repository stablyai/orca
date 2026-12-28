import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import {
  copyFile,
  link,
  lstat,
  open,
  readFile,
  readdir,
  readlink,
  realpath,
  rename,
  rm,
  symlink,
  unlink
} from 'node:fs/promises'
import { dirname, join, toNamespacedPath } from 'node:path'
import { isFileMissing } from '../../../errors/errno-code'
import { nodeFileContentsEqual } from '../../../file-content/node-file-content-equality'
import { dedupeInFlightRun } from '../../../concurrency/in-flight-run-dedupe'
import { renderOpenCodeTuiConfig } from './opencode-tui-config-registration'

type Change = () => Promise<void>
type Refresh = {
  sourceDir: string
  overlayDir: string
  excludedPluginEntries: ReadonlySet<string>
  tuiEntry?: string
  manifestName?: string
  current: () => boolean
}

const RUNTIME_FILES = new Set([
  '.gitignore',
  'package.json',
  'package-lock.json',
  'node_modules',
  'bun.lock',
  'bun.lockb'
])
const TUI_FILES = ['tui.jsonc', 'tui.json']
const CONFIG_LIMIT = 1024 * 1024

async function optional<T>(read: Promise<T>): Promise<T | undefined> {
  try {
    return await read
  } catch (error) {
    if (!isFileMissing(error)) {
      throw error
    }
    return undefined
  }
}

async function readConfig(path: string, managed: boolean) {
  const file = await lstat(path)
  if (!file.isFile() || file.size > CONFIG_LIMIT || (managed && file.nlink !== 1)) {
    throw new Error('Not an OpenCode config file')
  }
  return readFile(path, 'utf8')
}

// Replace only an existing overlay file, never a user's config through a symlink.
async function replaceCopy(path: string, previous: string, next: string, current: () => boolean) {
  const tmp = `${path}.${randomUUID()}.tmp`
  const file = await open(tmp, 'wx', 0o600)
  try {
    try {
      await file.writeFile(next)
    } finally {
      await file.close()
    }
    if ((await readConfig(path, true)) !== previous || !current()) {
      throw new Error('OpenCode overlay changed during refresh')
    }
    await rename(tmp, path)
  } finally {
    await rm(tmp, { force: true })
  }
}

// OpenCode 1.x needs a real copy with its relative plugins rebased and Orca's existing entry retained.
async function planTuiConfig(
  args: Refresh,
  names: Set<string>,
  changes: Change[],
  tracked?: Set<string>
): Promise<string | undefined> {
  const { tuiEntry, sourceDir, overlayDir, current } = args
  if (!tuiEntry) {
    return undefined
  }
  for (const name of TUI_FILES) {
    const path = join(overlayDir, name)
    const entry = await optional(lstat(path))
    if (!entry) {
      continue
    }
    if (entry.isSymbolicLink()) {
      return undefined
    }
    const previous = await readConfig(path, true)
    if (renderOpenCodeTuiConfig(previous, overlayDir, tuiEntry, 'canonical') !== previous) {
      throw new Error('Missing managed OpenCode TUI entry')
    }
    const sourceName = TUI_FILES.find((candidate) => names.has(candidate))
    // OpenCode may have saved preferences in a generated copy with no backing user file.
    if (!sourceName && tracked && !tracked.has(name)) {
      return name
    }
    const source = sourceName && (await realpath(join(sourceDir, sourceName)))
    const next = renderOpenCodeTuiConfig(
      source ? await readConfig(source, false) : '{}\n',
      source ? dirname(source) : sourceDir,
      tuiEntry,
      'overlay'
    )
    if (next !== previous) {
      changes.push(() => replaceCopy(path, previous, next, current))
    }
    names.delete(name)
    if (sourceName) {
      tracked?.add(name)
    } else {
      tracked?.delete(name)
    }
    // If JSONC takes priority, keep using the existing registered copy instead of adding another.
    if (name === 'tui.json' && sourceName === 'tui.jsonc') {
      names.delete(sourceName)
    }
    return name
  }
  return undefined
}

async function addLink(source: string, dest: string) {
  if (process.platform !== 'win32') {
    return symlink(source, dest)
  }
  if ((await lstat(source)).isDirectory()) {
    return symlink(source, dest, 'junction')
  }
  try {
    await link(source, dest)
  } catch (error) {
    if (await optional(lstat(dest))) {
      throw error
    }
    await copyFile(source, dest, constants.COPYFILE_EXCL)
  }
}

// A save by rename disconnects the hard link from the new source file.
async function planWindowsFile(
  args: Refresh,
  dest: string,
  target: string,
  present: boolean,
  changes: Change[]
) {
  const old = await lstat(dest, { bigint: true })
  const origin = await optional(lstat(target, { bigint: true }))
  if (origin && old.ino === origin.ino && old.dev === origin.dev) {
    return
  }
  if (!!origin !== present || (origin && !origin.isFile())) {
    throw new Error('OpenCode mirror source changed')
  }
  // Cross-volume mirrors are copies and can never match by inode.
  if (
    origin &&
    old.dev !== origin.dev &&
    old.size === origin.size &&
    old.size <= CONFIG_LIMIT &&
    (await nodeFileContentsEqual(dest, await readFile(target)))
  ) {
    return
  }
  changes.push(async () => {
    const tmp = present ? `${dest}.${randomUUID()}.tmp` : undefined
    if (tmp) {
      await addLink(target, tmp)
    }
    try {
      const now = await lstat(dest, { bigint: true })
      if (
        now.ino !== old.ino ||
        now.dev !== old.dev ||
        now.ctimeNs !== old.ctimeNs ||
        !args.current()
      ) {
        throw new Error('OpenCode mirror changed')
      }
      if (tmp) {
        await rename(tmp, dest)
      } else if (!(await optional(lstat(target)))) {
        await unlink(dest)
      }
    } finally {
      if (tmp) {
        await rm(tmp, { force: true })
      }
    }
  })
}

async function planEntries(
  args: Refresh,
  plugins: boolean,
  tracked: Set<string> | undefined,
  changes: Change[]
) {
  let source = plugins ? join(args.sourceDir, 'plugins') : args.sourceDir
  if (plugins && (await optional(lstat(source)))?.isSymbolicLink()) {
    source = await realpath(source)
  }
  const mirror = plugins ? join(args.overlayDir, 'plugins') : args.overlayDir
  if (!(await lstat(mirror)).isDirectory()) {
    return false
  }
  const entries = await optional(readdir(source))
  if (!entries && args.manifestName && !plugins) {
    return false
  }
  const names = new Set(entries)
  const generated = !plugins && (await planTuiConfig(args, names, changes, tracked))
  const excluded = (name: string) =>
    plugins
      ? args.excludedPluginEntries.has(name)
      : name === 'plugins' || name === generated || name.toLowerCase() === args.manifestName
  for (const entry of await readdir(mirror, { withFileTypes: true })) {
    const name = entry.name
    if (excluded(name)) {
      continue
    }
    const dest = join(mirror, name)
    const target = join(source, name)
    const present = names.delete(name)
    if (entry.isSymbolicLink()) {
      const matches = async () =>
        toNamespacedPath(await readlink(dest)) === toNamespacedPath(target)
      if (!(await matches())) {
        return false
      }
      if (!present) {
        changes.push(async () => {
          if (!(await optional(lstat(target))) && (await matches()) && args.current()) {
            await unlink(dest)
          }
        })
        tracked?.delete(name)
      } else {
        tracked?.add(name)
      }
    } else if (process.platform === 'win32' && tracked?.has(name) && entry.isFile()) {
      await planWindowsFile(args, dest, target, present, changes)
      if (!present) {
        tracked.delete(name)
      }
    } else if (present && (plugins || !RUNTIME_FILES.has(name))) {
      return false
    }
  }
  for (const name of names) {
    if (!excluded(name)) {
      changes.push(() => addLink(join(source, name), join(mirror, name)))
      tracked?.add(name)
    }
  }
  return true
}

const refreshes = new Map<string, Promise<boolean>>()

/** Reconcile an already verified pair in place. No directory or plugin is created here. */
export async function refreshOpenCodeOverlay(args: Refresh): Promise<boolean> {
  const refreshed = await dedupeInFlightRun(refreshes, args.overlayDir, () => refreshFiles(args))
  return refreshed && args.current()
}

async function refreshFiles(args: Refresh): Promise<boolean> {
  try {
    const manifest = args.manifestName && join(args.overlayDir, args.manifestName)
    const raw = manifest && (await readConfig(manifest, true))
    const previous = raw ? JSON.parse(raw) : undefined
    if (
      manifest &&
      (previous?.sourceConfigDir !== args.sourceDir ||
        !Array.isArray(previous.topLevelEntries) ||
        !Array.isArray(previous.pluginEntries))
    ) {
      return false
    }
    const top = previous ? new Set<string>(previous.topLevelEntries) : undefined
    const plugins = previous ? new Set<string>(previous.pluginEntries) : undefined
    const changes: Change[] = []
    if (
      !(await planEntries(args, false, top, changes)) ||
      !(await planEntries(args, true, plugins, changes))
    ) {
      return false
    }
    if (manifest && raw && top && plugins) {
      const updated = { ...previous, topLevelEntries: [...top], pluginEntries: [...plugins] }
      const next = `${JSON.stringify(updated, null, 2)}\n`
      if (next !== raw) {
        changes.push(() => replaceCopy(manifest, raw, next, args.current))
      }
    }
    for (const change of changes) {
      if (!args.current()) {
        return false
      }
      await change()
    }
    return true
  } catch {
    return false
  }
}
