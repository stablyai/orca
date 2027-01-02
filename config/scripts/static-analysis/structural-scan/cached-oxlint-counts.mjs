import { execFileSync } from 'node:child_process'
import { hash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { analysisSignature } from '../clone-result-cache/analysis-signature.mjs'
import { openCloneResultCache } from '../clone-result-cache/clone-result-cache.mjs'
import { threadArguments } from '../../tool-invocation/few-files-threads.mjs'
import { resolveOxlintInvocation } from '../../tool-invocation/oxlint-cli-invocation.mjs'
import { scanIndexedFiles } from './indexed-file-scan.mjs'

const SOURCE = /\.[cm]?[jt]sx?$/
// Past this many files one whole-tree scan is cheaper than path batches.
const MAX_BATCHED_FILES = 1_000
// Keeps each command line under the 32K characters Windows allows.
const FILES_PER_BATCH = 150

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
          readFileSync(path.join(import.meta.dirname, 'indexed-file-scan.mjs'), 'utf8'),
          analysisSignature(counterPath, [])
        ])
      ),
    maxEntries: 100_000
  })
  const counts = scanIndexedFiles(root, {
    cache,
    scanPaths: scanRoots,
    isWalked: (file) => SOURCE.test(file),
    scan: (missing) => {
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
        ({ filename }) =>
          path.relative(root, path.resolve(root, filename)).split(path.sep).join('/')
      )
      return new Map(
        missing.map((file) => [
          file,
          [...countDiagnostics(diagnosticsByFile.get(file) ?? [], root)]
        ])
      )
    }
  })
  return new Map([...counts.values()].flat())
}
