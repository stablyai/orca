import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Fails unless the commit holds each file and the checkout's copy of it is the commit's. A diff alone
 * would let an untracked file through: it shows no change against a commit that lacks it. It would also
 * let a changed one through whose index entry is marked assume-unchanged or skip-worktree, so what is on
 * disk is hashed and compared with the commit's blob, the index left out of it.
 */
export function assertHeldUnchanged(upstream, revision, files) {
  // Each row is `<mode> <type> <object>\t<file>`.
  const held = new Map(
    execFileSync('git', ['ls-tree', '-r', '-z', revision, '--', ...files], {
      cwd: upstream,
      encoding: 'utf8'
    })
      .split('\0')
      .filter(Boolean)
      .map((row) => {
        const [meta, file] = row.split('\t')
        return [file, meta.split(' ')[2]]
      })
  )
  const unheld = files.filter((file) => !held.has(file))
  if (unheld.length > 0) {
    throw new Error(`Not held by ${revision}:\n${unheld.join('\n')}`)
  }
  const onDisk = execFileSync('git', ['hash-object', '--', ...files], {
    cwd: upstream,
    encoding: 'utf8'
  })
    .trim()
    .split('\n')
  const changed = files.filter((file, index) => onDisk[index] !== held.get(file))
  if (changed.length > 0) {
    throw new Error(`Changed since ${revision}:\n${changed.join('\n')}`)
  }
}

/**
 * Gives each file its new contents, or leaves them all as they were. The new contents are written to a
 * staging directory in `at`, which must be on the files' volume, and swapped in one by one; when a swap
 * fails, those already swapped get their previous contents back.
 */
export function replaceTogether(at, files) {
  const staging = mkdtempSync(join(at, '.model-staging-'))
  const plan = files.map(({ target, contents }, index) => ({
    target,
    contents,
    staged: join(staging, String(index)),
    previous: existsSync(target) ? readFileSync(target) : undefined
  }))
  let swapped = []
  try {
    for (const file of plan) {
      writeFileSync(file.staged, file.contents)
    }
    for (const file of plan) {
      renameSync(file.staged, file.target)
      swapped.push(file)
    }
  } catch (error) {
    const unrestored = swapped.filter((file) => !putBack(file))
    throw unrestored.length === 0
      ? error
      : new Error(`Could not put back ${unrestored.map((file) => file.target).join(', ')}`, {
          cause: error
        })
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}

function putBack(file) {
  try {
    if (file.previous === undefined) {
      rmSync(file.target, { force: true })
    } else {
      writeFileSync(file.target, file.previous)
    }
    return true
  } catch {
    return false
  }
}
