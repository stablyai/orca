#!/usr/bin/env node
// Builds the SQLite library the macOS Bun AOT runtime loads instead of the system's, whose version
// depends on the macOS release. Pinned to the version Electron bundles, with Electron's options.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { MACOS_DEPLOYMENT_TARGET } from '../posix/build-provider-exec.mjs'

export const SQLITE_MACOS_PIN = JSON.parse(
  readFileSync(join(import.meta.dirname, 'sqlite-macos.json'), 'utf8')
)

const DOWNLOAD_ATTEMPTS = 3
const COMPILE_OPTIONS = [
  'SQLITE_DEFAULT_MEMSTATUS=0',
  'SQLITE_ENABLE_COLUMN_METADATA',
  'SQLITE_ENABLE_DBSTAT_VTAB',
  'SQLITE_ENABLE_FTS3',
  'SQLITE_ENABLE_FTS3_PARENTHESIS',
  'SQLITE_ENABLE_FTS5',
  'SQLITE_ENABLE_GEOPOLY',
  'SQLITE_ENABLE_MATH_FUNCTIONS',
  'SQLITE_ENABLE_PERCENTILE',
  'SQLITE_ENABLE_PREUPDATE_HOOK',
  'SQLITE_ENABLE_RBU',
  'SQLITE_ENABLE_RTREE',
  'SQLITE_ENABLE_SESSION'
]

function run(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8' })
  if (result.error || result.status !== 0) {
    throw new Error(
      `${command} failed while building SQLite: ${result.error?.message ?? result.stderr}`
    )
  }
  return result.stdout
}

const sha256 = (data) => createHash('sha256').update(data).digest('hex')

async function readPinnedArchive() {
  const cacheDir = process.env.ORCA_SQLITE_ARCHIVE_DIR
  const cached = cacheDir && join(cacheDir, basename(SQLITE_MACOS_PIN.url))
  if (cached && existsSync(cached)) {
    const archive = readFileSync(cached)
    if (sha256(archive) === SQLITE_MACOS_PIN.sha256) {
      console.log(`[build-sqlite-macos] Using the kept ${basename(cached)}`)
      return archive
    }
  }
  const archive = await downloadPinnedArchive()
  if (cached) {
    mkdirSync(cacheDir, { recursive: true })
    writeFileSync(cached, archive)
  }
  return archive
}

async function downloadPinnedArchive() {
  let lastError
  for (let attempt = 1; attempt <= DOWNLOAD_ATTEMPTS; attempt += 1) {
    try {
      const response = await fetch(SQLITE_MACOS_PIN.url, { signal: AbortSignal.timeout(60_000) })
      if (!response.ok) {
        throw new Error(`HTTP ${response.status} downloading ${SQLITE_MACOS_PIN.url}`)
      }
      const archive = Buffer.from(await response.arrayBuffer())
      const actual = sha256(archive)
      if (actual !== SQLITE_MACOS_PIN.sha256) {
        throw new Error(
          `SQLite archive checksum mismatch: expected ${SQLITE_MACOS_PIN.sha256}, got ${actual}`
        )
      }
      return archive
    } catch (error) {
      lastError = error
      await new Promise((resolve) => setTimeout(resolve, attempt * 1000))
    }
  }
  throw lastError
}

export async function buildSqliteMacos({ arch, output }) {
  if (arch !== 'arm64' && arch !== 'x64') {
    throw new Error(`Unsupported macOS SQLite architecture: ${arch}`)
  }
  const workDir = mkdtempSync(join(tmpdir(), 'orca-sqlite-macos-'))
  try {
    const archive = join(workDir, 'sqlite.zip')
    writeFileSync(archive, await readPinnedArchive())
    run('unzip', ['-q', archive, '-d', workDir])
    mkdirSync(dirname(output), { recursive: true })
    const machoArch = arch === 'x64' ? 'x86_64' : 'arm64'
    run('xcrun', [
      'clang',
      '-dynamiclib',
      '-arch',
      machoArch,
      '-O2',
      `-mmacosx-version-min=${MACOS_DEPLOYMENT_TARGET}`,
      // A call newer than the deployment target must fail here, not on an older Mac.
      '-Werror=unguarded-availability',
      '-Werror=unguarded-availability-new',
      '-install_name',
      '@loader_path/libsqlite3.dylib',
      ...COMPILE_OPTIONS.map((option) => `-D${option}`),
      join(workDir, basename(SQLITE_MACOS_PIN.url, '.zip'), 'sqlite3.c'),
      '-o',
      output
    ])
    chmodSync(output, 0o755)
    run('xcrun', ['lipo', output, '-verify_arch', machoArch])
    const minimum = /\bminos\s+(\S+)/.exec(run('xcrun', ['vtool', '-show-build', output]))?.[1]
    if (minimum !== MACOS_DEPLOYMENT_TARGET) {
      throw new Error(`SQLite targets macOS ${minimum}, expected ${MACOS_DEPLOYMENT_TARGET}`)
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true })
  }
}
