// Fails when a file differs from upstream by nothing but the app name.
// Usage: node config/quibo-branding/verify-upstream-text.mjs <upstream-commit> [folder…]
import { execFileSync } from 'node:child_process'

const [upstream, ...folders] = process.argv.slice(2)
if (!upstream) {
  console.error('Name the last synced upstream commit; see docs/quibo/UPSTREAM-SYNC.md.')
  process.exit(2)
}
const scope = folders.length > 0 ? folders : ['src/cli', 'src/shared']
const git = (...args) =>
  execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1024 * 1024 * 1024 })

const unbranded = (line) =>
  line
    .replace(/\b([Aa]) Quibo\b/g, '$1n Quibo')
    .replace(/Quibo/g, 'Orca')
    .replace(/\s+/g, ' ')
    .trim()

/** Lines this repo added that, with the name put back, are lines it removed. */
function nameOnlyLines(patch) {
  const lines = patch.split('\n').filter((line) => !/^(?:---|\+\+\+) /.test(line))
  const removed = new Set(lines.filter((l) => l.startsWith('-')).map((l) => unbranded(l.slice(1))))
  return lines.filter(
    (l) => l.startsWith('+') && l.includes('Quibo') && removed.has(unbranded(l.slice(1)))
  )
}

const patches = git('diff', '--no-ext-diff', '--no-renames', '-U0', upstream, '--', ...scope)
  .split(/^diff --git /m)
  .slice(1)
let added = 0
let failures = 0
const modified = Object.fromEntries(scope.map((folder) => [folder, 0]))
for (const patch of patches) {
  const file = patch.slice(0, patch.indexOf('\n')).split(' b/').pop()
  if (/^new file mode/m.test(patch)) {
    added++
    continue
  }
  modified[scope.find((folder) => file.startsWith(`${folder}/`))]++
  for (const line of nameOnlyLines(patch)) {
    failures++
    console.error(`${file}: ${line.slice(1).trim()}`)
  }
}
console.log(`Differ from ${upstream}: ${JSON.stringify(modified)}, plus ${added} added here.`)
if (failures > 0) {
  console.error(`${failures} line(s) differ from upstream only by the app name; restore them.`)
  process.exit(1)
}
