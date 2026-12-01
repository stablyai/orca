#!/usr/bin/env node

import { createHash } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'

const UNINSTALLER_REL_PATH = 'uninstaller/orca-uninstaller.exe'
const ALWAYS_STAGE_PER_ARCH = new Set(['Orca.exe', UNINSTALLER_REL_PATH])

function toPosixPath(path) {
  return path.replaceAll('\\', '/')
}

function assertSafeRelativePosixPath(relPath) {
  if (!relPath || relPath.startsWith('/') || relPath.includes(':')) {
    throw new Error(`Unsafe signing list path: ${relPath}`)
  }
  for (const segment of relPath.split('/')) {
    if (!segment || segment === '.' || segment === '..') {
      throw new Error(`Unsafe signing list path: ${relPath}`)
    }
  }
}

function fromPosixPath(baseDir, posixRelPath) {
  return join(baseDir, ...posixRelPath.split('/'))
}

function sha256File(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex')
}

function readSigningList(listPath) {
  return readFileSync(listPath, 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
}

/**
 * Combines per-architecture unsigned Windows inner PE stages into one SignPath batch,
 * staging byte-identical binaries once by SHA-256 while preserving per-arch restore mappings.
 */
export function combineInnerSigningBatch({
  inputDir,
  outputDir,
  manifestPath,
  listOutputDir,
  arches = ['x64', 'arm64']
}) {
  mkdirSync(outputDir, { recursive: true })
  const seenByHash = new Map()
  const entries = {}
  let uniqueFiles = 0
  let dedupedFiles = 0
  let dedupedBytes = 0

  for (const arch of arches) {
    const listPath = join(inputDir, arch, 'inner-signing-list.txt')
    const stageDir = join(inputDir, arch, 'signing-stage')
    if (!existsSync(listPath)) {
      throw new Error(`Missing staged inner signing list for ${arch} at ${listPath}`)
    }
    if (!existsSync(stageDir)) {
      throw new Error(`Missing staged inner binaries directory for ${arch} at ${stageDir}`)
    }
    if (listOutputDir) {
      mkdirSync(listOutputDir, { recursive: true })
      copyFileSync(listPath, join(listOutputDir, `inner-signing-list-${arch}.txt`))
    }

    const listedRelPaths = readSigningList(listPath).map(toPosixPath)
    if (!listedRelPaths.includes('Orca.exe')) {
      throw new Error(`Missing Orca.exe in ${arch} inner signing list`)
    }
    const allRelPaths = [...listedRelPaths, UNINSTALLER_REL_PATH]
    const archEntries = {}

    for (const relPath of allRelPaths) {
      assertSafeRelativePosixPath(relPath)
      const sourcePath = fromPosixPath(stageDir, relPath)
      if (!existsSync(sourcePath)) {
        throw new Error(`Missing staged PE file for ${arch}: ${sourcePath}`)
      }
      const digest = sha256File(sourcePath)
      const keepPerArch = ALWAYS_STAGE_PER_ARCH.has(relPath)
      const existingStaged = keepPerArch ? null : seenByHash.get(digest)
      if (existingStaged) {
        archEntries[relPath] = existingStaged
        dedupedFiles += 1
        dedupedBytes += statSync(sourcePath).size
        continue
      }
      const stagedPath = `${arch}/${relPath}`
      const destPath = fromPosixPath(outputDir, stagedPath)
      mkdirSync(dirname(destPath), { recursive: true })
      copyFileSync(sourcePath, destPath)
      if (!keepPerArch) {
        seenByHash.set(digest, stagedPath)
      }
      archEntries[relPath] = stagedPath
      uniqueFiles += 1
    }

    entries[arch] = archEntries
  }

  writeFileSync(manifestPath, `${JSON.stringify({ version: 1, entries }, null, 2)}\n`)
  return { uniqueFiles, dedupedFiles, dedupedBytes }
}

const isCliInvocation =
  Boolean(process.argv[1]) &&
  realpathSync(import.meta.filename) === realpathSync(resolve(process.argv[1]))

if (isCliInvocation) {
  const [command, inputDir, outputDir, manifestPath, listOutputDir] = process.argv.slice(2)
  if (command !== 'combine' || !inputDir || !outputDir || !manifestPath) {
    process.stderr.write(
      'Usage: windows-inner-signing-batch.mjs combine <inputDir> <outputDir> <manifestPath> [listOutputDir]\n'
    )
    process.exit(2)
  }
  const { uniqueFiles, dedupedFiles, dedupedBytes } = combineInnerSigningBatch({
    inputDir: resolve(inputDir),
    outputDir: resolve(outputDir),
    manifestPath: resolve(manifestPath),
    listOutputDir: listOutputDir ? resolve(listOutputDir) : undefined
  })
  console.log(
    `[windows-inner-signing-batch] staged ${uniqueFiles} unique PE file(s) across x64+arm64 ` +
      `(deduplicated ${dedupedFiles} identical file(s), -${(dedupedBytes / (1024 * 1024)).toFixed(2)} MiB raw)`
  )
}
