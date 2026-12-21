import {
  constants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { join, resolve } from 'node:path'

export const QUIBO_USER_DATA_DIR_NAME = 'Quibo'
export const ORCA_USER_DATA_DIR_NAME = 'orca'
const MIGRATION_MARKER_FILE = 'quibo-orca-migration.json'
const PLUGINS_DATA_DIR_NAME = 'plugins-data'
const STALE_COPY_SUFFIX = '.pre-orca-import'

// Why: Chromium locks/sockets and volatile caches belong to the running Orca; copying them could confuse Quibo.
const SKIPPED_ENTRY_NAMES = new Set([
  'Cache',
  'Code Cache',
  'GPUCache',
  'DawnCache',
  'DawnGraphiteCache',
  'DawnWebGPUCache',
  'GraphiteDawnCache',
  'DevToolsActivePort'
])

export type QuiboOrcaMigrationResult =
  | { status: 'skipped' }
  | { status: 'copied'; copiedFiles: number; sourceFound: boolean }
  | { status: 'incomplete'; copiedFiles: number; failedFiles: number }

function shouldSkipEntry(name: string): boolean {
  return (
    SKIPPED_ENTRY_NAMES.has(name) ||
    name.startsWith('Singleton') ||
    name.endsWith('.lock') ||
    name.endsWith('.pid') ||
    name.endsWith('.sock')
  )
}

type CopyTally = { copiedFiles: number; failedFiles: number }

/**
 * Why: a Quibo build that ran before this import may have seeded plugin settings; a newer Orca file
 * then holds the person's real data (e.g. saved organisations), so it replaces the stale copy.
 */
function replaceIfOrcaIsNewer(from: string, to: string, tally: CopyTally): void {
  if (statSync(from).mtimeMs <= statSync(to).mtimeMs) {
    return
  }
  if (readFileSync(from).equals(readFileSync(to))) {
    return
  }
  copyFileSync(to, `${to}${STALE_COPY_SUFFIX}`)
  copyFileSync(from, to)
  tally.copiedFiles += 1
  console.log(`[quibo-migration] Replaced older ${to} with Orca's copy.`)
}

// Why: COPYFILE_EXCL never overwrites, so Quibo's own files win, except stale plugin data (see above).
function copyMissingEntries(
  sourceDir: string,
  targetDir: string,
  tally: CopyTally,
  pluginData = false
): void {
  for (const name of readdirSync(sourceDir)) {
    if (shouldSkipEntry(name)) {
      continue
    }
    const from = join(sourceDir, name)
    const to = join(targetDir, name)
    try {
      const stat = lstatSync(from)
      if (stat.isDirectory()) {
        mkdirSync(to, { recursive: true, mode: 0o700 })
        copyMissingEntries(from, to, tally, pluginData || name === PLUGINS_DATA_DIR_NAME)
      } else if (stat.isFile()) {
        copyIntoTarget(from, to, tally, pluginData)
      }
    } catch (error) {
      tally.failedFiles += 1
      console.error(`[quibo-migration] Could not copy ${from}:`, error)
    }
  }
}

function copyIntoTarget(from: string, to: string, tally: CopyTally, pluginData: boolean): void {
  try {
    copyFileSync(from, to, constants.COPYFILE_EXCL)
    tally.copiedFiles += 1
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
      throw error
    }
    // Copies get a fresh mtime, so a retried pass never re-replaces a file this import wrote.
    if (pluginData && !to.endsWith(STALE_COPY_SUFFIX)) {
      replaceIfOrcaIsNewer(from, to, tally)
    }
  }
}

/** One-time, copy-only import of Orca's userData into Quibo's own folder; the Orca folder is never moved or deleted. */
export function migrateOrcaDataToQuiboUserData({
  appDataPath,
  userDataPath
}: {
  appDataPath: string
  userDataPath: string
}): QuiboOrcaMigrationResult {
  if (resolve(userDataPath) !== resolve(join(appDataPath, QUIBO_USER_DATA_DIR_NAME))) {
    return { status: 'skipped' }
  }
  const markerPath = join(userDataPath, MIGRATION_MARKER_FILE)
  if (existsSync(markerPath)) {
    return { status: 'skipped' }
  }

  mkdirSync(userDataPath, { recursive: true, mode: 0o700 })
  const orcaDataPath = join(appDataPath, ORCA_USER_DATA_DIR_NAME)
  const sourceFound = existsSync(orcaDataPath)
  const tally: CopyTally = { copiedFiles: 0, failedFiles: 0 }
  if (sourceFound) {
    copyMissingEntries(orcaDataPath, userDataPath, tally)
  }

  // Why: a failed pass keeps no marker so the next launch retries; copies already made are skipped via COPYFILE_EXCL.
  if (tally.failedFiles > 0) {
    return { status: 'incomplete', copiedFiles: tally.copiedFiles, failedFiles: tally.failedFiles }
  }
  writeFileSync(
    markerPath,
    JSON.stringify(
      { migratedAt: new Date().toISOString(), sourceFound, copiedFiles: tally.copiedFiles },
      null,
      2
    ),
    { mode: 0o600 }
  )
  console.log(
    `[quibo-migration] Copied ${tally.copiedFiles} file(s) from Orca data (${sourceFound ? 'found' : 'not found'}).`
  )
  return { status: 'copied', copiedFiles: tally.copiedFiles, sourceFound }
}
