// Lists every `COMPAT(<name>)` tag in tracked files: the removal backlog for a compatibility path.
// Usage: pnpm compat:list [name]   (e.g. pnpm compat:list layout-owner; no name lists every tag)
import { execFileSync } from 'node:child_process'

const name = process.argv[2]
const pattern = name ? `COMPAT(${name}` : 'COMPAT('
let out = ''
try {
  out = execFileSync('git', ['grep', '-n', '-F', pattern, '--', '.', ':!*-baseline.txt'], {
    encoding: 'utf8',
    maxBuffer: 1 << 26
  })
} catch (error) {
  // git grep exits 1 when nothing matches.
  if (error.status !== 1) {
    throw error
  }
}
const lines = out
  .split('\n')
  .filter(
    (line) => line.length > 0 && !line.startsWith('config/scripts/static-analysis/compat-tags/')
  )
for (const line of lines) {
  console.log(line.replace(/:\s*(\/\/|\/\*\*?|\*|\{\/\*)\s*/, ': '))
}
console.log(`${lines.length} ${pattern}${name ? ')' : ''} tag${lines.length === 1 ? '' : 's'}`)
