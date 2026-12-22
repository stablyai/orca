import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'

// Quibo-owned paths without "quibo" in the name. All are fork-only except CODEOWNERS, which names our reviewers.
const OWNED_WITHOUT_QUIBO_NAME = [
  '.github/CODEOWNERS',
  'scripts/',
  'src/main/factory-workers/',
  'src/main/ipc/notion/',
  'src/main/notion/',
  'src/main/runtime/integrations/notion/',
  'src/main/runtime/rpc/methods/integrations/notion/',
  'src/renderer/src/components/factory-page/',
  'src/renderer/src/components/library-page/',
  'src/renderer/src/components/settings/notion/',
  'src/renderer/src/components/task-page/notion/',
  'src/renderer/src/components/task-page/split-list/',
  'src/renderer/src/lib/factory-workers/',
  'src/renderer/src/runtime/notion/',
  'src/renderer/src/web/preload-api/notion/',
  'src/shared/factory-workers/',
  'src/shared/notion/',
  'src/shared/rpc-contract/notion/'
]

/** An entry ending in `/` covers the whole folder; any other entry is one exact file. */
export function matchesPathEntry(path, entry) {
  return entry.endsWith('/') ? path.startsWith(entry) : path === entry
}

function isQuiboOwned(path) {
  return (
    /quibo/i.test(path) || OWNED_WITHOUT_QUIBO_NAME.some((entry) => matchesPathEntry(path, entry))
  )
}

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
    if (!isQuiboOwned(path)) {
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
