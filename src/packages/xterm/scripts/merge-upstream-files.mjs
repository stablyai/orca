import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { dirname, join } from 'node:path'
import { runProcess } from '@orca/process-host'

function listFiles(root, path) {
  const absolute = join(root, path)
  if (!existsSync(absolute)) {
    return []
  }
  if (!statSync(absolute).isDirectory()) {
    return [path]
  }
  return readdirSync(absolute).flatMap((name) => listFiles(root, `${path}/${name}`))
}

function read(root, file) {
  const path = join(root, file)
  return existsSync(path) ? readFileSync(path) : null
}

function same(left, right) {
  return left === null || right === null ? left === right : left.equals(right)
}

async function mergeText(ours, base, theirs) {
  const result = await runProcess({
    program: 'git',
    args: ['merge-file', '-p', '-L', 'orca', '-L', 'base', '-L', 'upstream', ours, base, theirs],
    timeoutMs: 60_000,
    maxOutputBytes: 64 * 1024 * 1024
  })
  // The exit code counts conflicts, up to 127; larger codes are failures.
  if (result.code === null || result.code > 127) {
    throw new Error(`git merge-file failed for ${ours}:\n${result.stderr}`)
  }
  return { text: result.stdout, conflicts: result.code }
}

/** Vendored files that differ from the upstream commit they came from. */
export function listOrcaChanges({ ours, base, paths }) {
  const files = new Set(paths.flatMap((p) => [...listFiles(base, p), ...listFiles(ours, p)]))
  return [...files].sort().filter((file) => !same(read(ours, file), read(base, file)))
}

/**
 * Three-way merge of upstream's `base` to `theirs` into `ours`, file by file. Edits on one side
 * only are taken as they are; both-sided edits are merged, leaving markers where they overlap.
 * With `write: false` it only reports what would happen.
 */
export async function mergeUpstreamFiles({ ours, base, theirs, paths, write = true }) {
  const report = { updated: [], merged: [], added: [], removed: [], conflicts: [] }
  const files = new Set(paths.flatMap((p) => [...listFiles(base, p), ...listFiles(theirs, p)]))
  for (const file of [...files].sort()) {
    const [mine, before, after] = [read(ours, file), read(base, file), read(theirs, file)]
    if (same(before, after) || same(mine, after)) {
      continue
    }
    const target = join(ours, file)
    if (after === null) {
      if (same(mine, before)) {
        if (write) {
          rmSync(target, { force: true })
        }
        report.removed.push(file)
      } else {
        report.conflicts.push(`${file}: upstream deleted it, Orca changed it`)
      }
      continue
    }
    if (mine === null && before !== null) {
      report.conflicts.push(`${file}: Orca deleted it, upstream changed it`)
      continue
    }
    if (mine !== null && before === null) {
      report.conflicts.push(`${file}: both sides added it`)
      continue
    }
    if (mine === null || same(mine, before)) {
      if (write) {
        mkdirSync(dirname(target), { recursive: true })
        writeFileSync(target, after)
      }
      report[mine === null ? 'added' : 'updated'].push(file)
      continue
    }
    const { text, conflicts } = await mergeText(target, join(base, file), join(theirs, file))
    if (write) {
      writeFileSync(target, text)
    }
    report.merged.push(file)
    if (conflicts > 0) {
      report.conflicts.push(`${file}: ${conflicts} overlapping edits`)
    }
  }
  return report
}
