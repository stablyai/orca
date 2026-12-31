import { readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { compareAppVersions, isValidAppVersion } from '#shared/app-lifecycle/identity/app-version'
import { normalizeTagToVersion } from '#shared/updater/release-channel'
import {
  claimReadyMacDaemonCopy,
  describeMacDaemonCopy,
  type MacDaemonBundle
} from './macos-daemon-bundle'

const READY_FILE = 'ready-for'
const NODE_STANDBY_FILE = 'standby-for'
/** An offered update nobody installs must not keep its helper for good. */
const UNUSED_NEXT_VERSION_MS = 14 * 24 * 60 * 60 * 1000

type ReadyCopy = { directory: string; version: string; preparedAtMs: number }

async function describeExecutable(directory: string): Promise<string> {
  const { ino, size, mtimeMs } = await stat(describeMacDaemonCopy(directory, 'bun-jit').execPath)
  return `${ino}-${size}-${mtimeMs}`
}

/** Written before the copy is published, so a copy without it never counts as checked. */
export async function recordMacDaemonJitReady(directory: string, version: string): Promise<void> {
  const record = `${normalizeTagToVersion(version)}\n${await describeExecutable(directory)}`
  await writeFile(join(directory, READY_FILE), record, { mode: 0o600 })
}

async function readReadyCopy(directory: string): Promise<ReadyCopy | null> {
  try {
    const path = join(directory, READY_FILE)
    const [version = '', executable] = (await readFile(path, 'utf8')).split('\n')
    if (!isValidAppVersion(version) || executable !== (await describeExecutable(directory))) {
      return null
    }
    return { directory, version, preparedAtMs: (await stat(path)).mtimeMs }
  } catch {
    return null
  }
}

export async function listReadyMacDaemonJitCopies(root: string): Promise<ReadyCopy[]> {
  const names = await readdir(root).catch((): string[] => [])
  const copies = await Promise.all(
    names
      .filter((name) => !name.includes('.staging-'))
      .map((name) => readReadyCopy(join(root, name)))
  )
  return copies.filter((copy) => copy !== null)
}

export async function findReadyMacDaemonJitCopy(
  root: string,
  version: string
): Promise<string | null> {
  const wanted = normalizeTagToVersion(version)
  const copies = await listReadyMacDaemonJitCopies(root)
  return copies.find((copy) => copy.version === wanted)?.directory ?? null
}

/** This version's checked JIT helper for a launch, or null; costs a few file reads. */
export async function claimReadyMacDaemonJitCopy(
  root: string,
  version: string
): Promise<MacDaemonBundle | null> {
  const directory = await findReadyMacDaemonJitCopy(root, version)
  return directory ? claimReadyMacDaemonCopy(directory, 'bun-jit') : null
}

/** Keeps this Node copy for as long as the version's JIT helper, which may need it to fall back. */
export async function recordMacDaemonNodeStandby(
  directory: string,
  version: string
): Promise<void> {
  await writeFile(join(directory, NODE_STANDBY_FILE), normalizeTagToVersion(version), {
    mode: 0o600
  })
}

async function listNodeStandbyCopies(root: string, version: string): Promise<string[]> {
  const directories = (await readdir(root).catch((): string[] => []))
    .filter((name) => !name.includes('.staging-'))
    .map((name) => join(root, name))
  const versions = await Promise.all(
    directories.map((directory) =>
      readFile(join(directory, NODE_STANDBY_FILE), 'utf8').catch(() => null)
    )
  )
  return directories.filter((_, index) => versions[index] === version)
}

/** This version's helper with its Node standby, and the newest helper fetched ahead of an update. */
export async function macDaemonJitCopiesToKeep(
  root: string,
  appVersion: string
): Promise<Set<string>> {
  const current = normalizeTagToVersion(appVersion)
  const copies = await listReadyMacDaemonJitCopies(root)
  const next = copies
    .filter(
      ({ version, preparedAtMs }) =>
        compareAppVersions(version, current) > 0 &&
        Date.now() - preparedAtMs < UNUSED_NEXT_VERSION_MS
    )
    .sort((a, b) => compareAppVersions(b.version, a.version))
    .at(0)
  const standbys = copies.some(({ version }) => version === current)
    ? await listNodeStandbyCopies(root, current)
    : []
  return new Set([
    ...copies
      .filter((copy) => copy.version === current || copy === next)
      .map(({ directory }) => directory),
    ...standbys
  ])
}
