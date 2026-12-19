import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'

const QUIBO_OWNED = [
  /^src\/packages\/quibo(?:-engine)?\//,
  /^resources\/plugins\/(?:launch\/)?quibo[.-][^/]+\//,
  /^docs\/quibo\//
]

/** @returns {{ modified: string[], added: string[] }} */
export function findCoreTouches({ cwd = process.cwd(), upstream = 'upstream/main' } = {}) {
  const git = (...args) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  const base = git('merge-base', upstream, 'HEAD').trim()
  // -z keeps paths unquoted on every platform; --no-renames surfaces a moved core file as a deletion.
  const fields = git('diff', '--name-status', '--no-renames', '-z', base, 'HEAD').split('\0')
  /** @type {{ modified: string[], added: string[] }} */
  const touches = { modified: [], added: [] }
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const [status, path] = [fields[i], fields[i + 1]]
    if (!QUIBO_OWNED.some((owned) => owned.test(path))) {
      touches[status === 'A' ? 'added' : 'modified'].push(path)
    }
  }
  return touches
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const upstream = process.argv[2]
  const { modified, added } = findCoreTouches({ upstream })
  console.log(`Upstream files changed (merge risk): ${modified.length}`)
  modified.forEach((path) => console.log(`  ${path}`))
  console.log(`Files added outside Quibo-owned paths: ${added.length}`)
  added.forEach((path) => console.log(`  ${path}`))
}
