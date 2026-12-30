import { spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { isAbsolute, relative, sep } from 'node:path'
import { createInterface } from 'node:readline'

function pathsFromGit(...args) {
  const result = spawnSync('git', ['--literal-pathspecs', ...args], {
    env: { ...process.env, GIT_NO_LAZY_FETCH: '1' },
    windowsHide: true,
    maxBuffer: 32 * 1024 * 1024
  })
  if (result.error) {
    throw result.error
  }
  if (args[0] === 'grep' && result.status === 1 && !result.stderr.length) {
    return []
  }
  if (result.status !== 0 || result.stderr.length) {
    throw new Error(result.stderr.toString().trim() || 'Git did not finish the search.')
  }
  const output = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(result.stdout)
  return output ? output.slice(0, -1).split('\0') : []
}

function repoPath(path) {
  const scope = relative(process.cwd(), path).replaceAll(sep, '/')
  if (!path || isAbsolute(path) || isAbsolute(scope) || scope === '..' || scope.startsWith('../')) {
    throw new Error('Use literal paths relative to the repository root.')
  }
  return scope || '.'
}

async function search(pattern, ...paths) {
  if (!pattern || !paths.length || process.stdin.isTTY) {
    throw new Error(
      'Usage: git rev-list --max-count=20 HEAD | pnpm -s history:grep <extended-regexp> <path> [...]'
    )
  }
  const scope = paths.map(repoPath)
  const files = new Set()
  let previous
  for await (const commit of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit)) {
      throw new Error('Expected one full commit ID per line.')
    }
    const ref = `${commit}^{commit}`
    let changed = scope
    if (previous) {
      // Treat renames as a deletion and an addition, including moves across the search boundary.
      changed = pathsFromGit(
        'diff-tree',
        '-r',
        '-z',
        '--name-only',
        '--no-renames',
        previous,
        ref,
        '--',
        ...scope
      )
      // A full search avoids oversized command lines on Windows and long pathspec lists.
      if (changed.join('\0').length > 16_000) {
        files.clear()
        changed = scope
      }
    }
    for (const path of changed) {
      files.delete(path)
    }
    if (changed.length) {
      const matches = pathsFromGit(
        'grep',
        '-Elaz',
        // diff-tree reports the submodule root, so keep matches in this repository.
        '--no-recurse-submodules',
        '--no-color',
        '--no-textconv',
        '--full-name',
        '-e',
        pattern,
        ref,
        '--',
        ...changed
      )
      for (const match of matches) {
        files.add(match.slice(ref.length + 1))
      }
    }
    if (!process.stdout.write(`${JSON.stringify({ commit, files: [...files].sort() })}\n`)) {
      await once(process.stdout, 'drain')
    }
    previous = ref
  }
}

try {
  await search(...process.argv.slice(2))
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
