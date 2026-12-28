// Lists every `COMPAT(<name>)` tag in tracked files: the removal backlog for a compatibility path.
// Usage: pnpm compat:list [name]   (e.g. pnpm compat:list layout-owner; no name lists every tag)
import { execFileSync } from 'node:child_process'

const NOT_TAGS = [
  ':!*-baseline.txt',
  ':!config/scripts/static-analysis/compat-tags',
  ':!config/scripts/static-analysis/process-boundaries/check-compat-tag-ratchet.mjs',
  ':!config/scripts/static-analysis/README.md',
  ':!docs/ARCHITECTURE.md'
]

const name = process.argv[2]
const pattern = name ? `COMPAT(${name}` : 'COMPAT('
let out = ''
try {
  out = execFileSync('git', ['grep', '--no-color', '-n', '-F', pattern, '--', '.', ...NOT_TAGS], {
    encoding: 'utf8',
    maxBuffer: 1 << 26
  })
} catch (error) {
  // git grep exits 1 when nothing matches.
  if (error.status !== 1) {
    throw error
  }
}
const lines = out.split('\n').filter((line) => line.length > 0)
for (const line of lines) {
  console.log(line.replace(/:\s*(\/\/|\/\*\*?|\*|\{\/\*)\s*/, ': '))
}
console.log(`${lines.length} ${pattern}${name ? ')' : ''} tag${lines.length === 1 ? '' : 's'}`)
