import { execFileSync } from 'node:child_process'
import { hash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { analysisSignature } from '../clone-result-cache/analysis-signature.mjs'
import { changeStamp } from '../clone-result-cache/change-stamp.mjs'
import { openCloneResultCache } from '../clone-result-cache/clone-result-cache.mjs'
import { threadArguments } from '../../tool-invocation/few-files-threads.mjs'
import { resolveOxlintInvocation } from '../../tool-invocation/oxlint-cli-invocation.mjs'

const SOURCE = /\.[cm]?[jt]sx?$/
// Past this many files one whole-tree scan is cheaper than path batches.
const MAX_BATCHED_FILES = 1_000
// Keeps each command line under the 32K characters Windows allows.
const FILES_PER_BATCH = 150

function listFiles(root, scanRoots) {
  return execFileSync(
    'git',
    ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--deduplicate', '--'].concat(
      scanRoots
    ),
    { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
  ).split('\0')
}

/** A whole-tree scan skips ignored files, tracked ones too. */
function readIgnoreFiles(root, names) {
  return ['.gitignore', ...names.filter((name) => name.endsWith('/.gitignore'))].flatMap((file) => {
    const stamp = changeStamp(path.join(root, file))
    // A deleted file stays listed until its deletion is staged.
    return stamp ? [{ file, stamp, text: readFileSync(path.join(root, file), 'utf8') }] : []
  })
}

/** Untracked files count too: Oxlint reads them, and a new file is where a new finding is likeliest. */
function readSources(root, names) {
  const sources = new Map()
  for (const file of names.filter((name) => SOURCE.test(name))) {
    try {
      const stamp = changeStamp(path.join(root, file))
      sources.set(file, { stamp, text: readFileSync(path.join(root, file), 'utf8') })
    } catch {
      // Deleted in the working tree but still tracked.
    }
  }
  return sources
}

function runOxlint(root, configPath, paths) {
  const oxlint = resolveOxlintInvocation(root)
  // Warnings exit 0; a parse or plugin failure exits non-zero and throws here.
  const output = execFileSync(
    oxlint.command,
    [
      ...oxlint.prefixArgs,
      '--config',
      configPath,
      '--no-error-on-unmatched-pattern',
      '--format',
      'json',
      ...paths
    ],
    { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true }
  )
  return JSON.parse(output).diagnostics
}

/**
 * `countDiagnostics` over `scanRoots`, linting only file content no worktree of this clone has linted.
 * `counterPath` is the module of `countDiagnostics`.
 * Only for rules that judge each file alone: `pluginPath` and what it imports must be all they read.
 */
export function collectCachedOxlintCounts(
  root,
  { name, configPath, pluginPath, counterPath, scanRoots, countDiagnostics }
) {
  const cache = openCloneResultCache(root, {
    name,
    disableVariable: 'ORCA_OXLINT_COUNTS_CACHE',
    signature: () =>
      hash(
        'sha256',
        JSON.stringify([
          analysisSignature(path.join(root, pluginPath), ['oxlint']),
          readFileSync(path.join(root, configPath), 'utf8'),
          readFileSync(import.meta.filename, 'utf8'),
          analysisSignature(counterPath, [])
        ])
      ),
    maxEntries: 100_000
  })
  const names = listFiles(root, scanRoots)
  const ignoreFiles = readIgnoreFiles(root, names)
  const ignoreRules = hash(
    'sha256',
    JSON.stringify(ignoreFiles.map(({ file, text }) => [file, text]))
  )
  const sources = readSources(root, names)
  const keys = new Map(
    [...sources].map(([file, { text }]) => [
      file,
      hash('sha256', `${file}\0${ignoreRules}\0${text}`, 'base64url')
    ])
  )
  const missing = [...keys.keys()].filter((file) => !cache.get(keys.get(file)))
  const batches =
    missing.length > MAX_BATCHED_FILES
      ? [scanRoots]
      : Array.from({ length: Math.ceil(missing.length / FILES_PER_BATCH) }, (_, index) =>
          missing.slice(index * FILES_PER_BATCH, (index + 1) * FILES_PER_BATCH)
        )
  const diagnosticsByFile = Map.groupBy(
    batches.flatMap((paths) =>
      runOxlint(root, configPath, [
        ...(paths === scanRoots ? [] : threadArguments(paths.length)),
        ...paths
      ])
    ),
    ({ filename }) => path.relative(root, path.resolve(root, filename)).split(path.sep).join('/')
  )
  for (const file of missing) {
    cache.set(keys.get(file), [...countDiagnostics(diagnosticsByFile.get(file) ?? [], root)])
  }
  // Oxlint read the files itself, so an edit meanwhile may have been counted under another content's key.
  if (
    missing.length > 0 &&
    missing.every((file) => changeStamp(path.join(root, file)) === sources.get(file).stamp) &&
    isDeepStrictEqual(readIgnoreFiles(root, listFiles(root, scanRoots)), ignoreFiles)
  ) {
    cache.save()
  }
  return new Map([...keys.values()].flatMap((key) => cache.get(key)))
}
