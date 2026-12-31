import { execFileSync } from 'node:child_process'
import { lstatSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { runProcessSync } from '@orca/process-host'
import { findBaseRef, resolvePullRequestDiffBase } from './git-pull-request-diff-base.mjs'

export function runGit(root, args, options = {}) {
  return execFileSync('git', args, {
    cwd: root,
    encoding: options.encoding ?? 'utf8',
    maxBuffer: 64 * 1024 * 1024
  })
}

function splitNullDelimited(output) {
  return output.split('\0').filter(Boolean)
}

function resolveBase(root, requestedBase) {
  const base = findBaseRef(root, requestedBase)
  if (!base) {
    throw new Error('Pass the pull request base SHA or make origin/main available locally.')
  }
  return base
}

/** The commit a change is judged against: a merge ref's first parent in CI, else the merge base. */
export function resolveComparisonBase(root, requestedBase) {
  // PR checkout HEAD is the merge commit: first parent identifies base without shallow-clone missing payload ancestry.
  // Local branch tips still need merge-base to isolate their changes.
  return (
    resolvePullRequestDiffBase(root, null) ??
    runGit(root, ['merge-base', resolveBase(root, requestedBase), 'HEAD']).trim()
  )
}

/** False for symlinks, which may dangle or point at a directory. */
export function isRegularFile(file) {
  return lstatSync(file, { throwIfNoEntry: false })?.isFile() ?? false
}

/** Renames have both paths. Deletions have no `file` and additions have no `basePath`. */
export function listTrackedChanges(root, comparisonBase) {
  const entries = splitNullDelimited(
    runGit(root, ['diff', '--name-status', '--find-renames', '-z', comparisonBase, '--'])
  )
  const changes = []
  for (let index = 0; index < entries.length;) {
    const status = entries[index++][0]
    const source = entries[index++]
    if (status === 'R' || status === 'C') {
      changes.push({ file: entries[index++], basePath: status === 'R' ? source : null })
    } else {
      changes.push({
        file: status === 'D' ? null : source,
        basePath: status === 'A' ? null : source
      })
    }
  }
  return changes
}

export function listChangedFiles(root, comparisonBase) {
  const changes = listTrackedChanges(root, comparisonBase)
  const untracked = splitNullDelimited(
    runGit(root, ['ls-files', '--others', '--exclude-standard', '-z'])
  )
  return [...changes, ...untracked.map((file) => ({ file, basePath: null, untracked: true }))]
}

/**
 * Changed files with their text now (`source`) and at the base (`baseSource`), so a check can count something before and after.
 * `includePath` applies to each side. For a whole-tree count at the base, use `sourcesAtBase`.
 */
export function readChangedSources(
  root,
  comparisonBase,
  includePath,
  changedFiles = listChangedFiles(root, comparisonBase)
) {
  const included = (file) => (file && includePath(file) ? file : null)
  const changes = changedFiles
    .map(({ file, basePath }) => ({ file: included(file), basePath: included(basePath) }))
    .filter(({ file, basePath }) => file || basePath)
  const sources = new Map(
    readBaseSources(
      root,
      comparisonBase,
      changes.flatMap(({ basePath }) => basePath ?? [])
    ).map(({ file, source }) => [file, source])
  )
  return changes.map(({ file, basePath }) => {
    const current = file && path.join(root, file)
    return {
      file,
      basePath,
      source: current && isRegularFile(current) ? readFileSync(current, 'utf8') : null,
      baseSource: sources.get(basePath) ?? null
    }
  })
}

/** `sources` (path to text, all accepted by `includePath`) as they were at the change's base. */
export function sourcesAtBase(root, sources, includePath) {
  const base = new Map(sources)
  const changes = readChangedSources(root, resolveComparisonBase(root), includePath)
  for (const { file } of changes) {
    base.delete(file)
  }
  for (const { basePath, baseSource } of changes) {
    if (basePath) {
      base.set(basePath, baseSource)
    }
  }
  return base
}

function readBaseSourceBatch(root, comparisonBase, files) {
  // Git 2.25 supports --batch; its newline protocol cannot represent newline paths.
  if (files.some((file) => /[\r\n]/.test(`${comparisonBase}:${file}`))) {
    return null
  }
  try {
    const result = runProcessSync({
      program: 'git',
      args: ['cat-file', '--batch'],
      cwd: root,
      input: files.map((file) => `${comparisonBase}:${file}\n`).join(''),
      captureStdoutAsBytes: true,
      maxOutputBytes: 64 * 1024 * 1024,
      timeoutMs: null
    })
    if (result.code !== 0 || !result.stdoutBytes) {
      return null
    }
    const output = result.stdoutBytes
    const sources = []
    let offset = 0
    for (const file of files) {
      const end = output.indexOf(10, offset)
      if (end === -1) {
        return null
      }
      const header = output.subarray(offset, end).toString('utf8')
      offset = end + 1
      if (header === `${comparisonBase}:${file} missing`) {
        continue
      }
      const match = /^[0-9a-f]{40}(?:[0-9a-f]{24})? blob (\d+)$/.exec(header)
      if (!match) {
        return null
      }
      const size = Number(match[1])
      if (!Number.isSafeInteger(size) || output[offset + size] !== 10) {
        return null
      }
      sources.push({ file, source: output.subarray(offset, offset + size).toString('utf8') })
      offset += size + 1
    }
    return offset === output.length ? sources : null
  } catch {
    // Preserve per-file reads when a batch exceeds the output limit or cannot run.
    return null
  }
}

export function readBaseSources(root, comparisonBase, paths) {
  const records = []
  for (let start = 0; start < paths.length; start += 32) {
    const batch = paths.slice(start, start + 32)
    let sources = readBaseSourceBatch(root, comparisonBase, batch)
    if (sources === null) {
      sources = []
      for (const file of batch) {
        try {
          const result = runProcessSync({
            program: 'git',
            args: ['show', `${comparisonBase}:${file}`],
            cwd: root,
            maxOutputBytes: 64 * 1024 * 1024,
            timeoutMs: null
          })
          if (result.code === 0) {
            sources.push({ file, source: result.stdout })
          }
        } catch {
          // Failed source reads were already skipped by the per-file implementation.
          continue
        }
      }
    }
    records.push(...sources)
  }
  return records
}
