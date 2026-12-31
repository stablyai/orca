import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { runE2eTypecheck } from './run-e2e-typecheck.mjs'
import {
  describeCounts,
  runStrictCheck
} from '../../static-analysis/ratchet-baseline/ratchet-baseline.mjs'

// No type errors in tests/ or the src/ they import: missing helpers otherwise hide until gated hosts run their specs (#30231).

// Imported mobile/cloud errors vary with each CI job’s installed workspaces, so they do not count.
const COUNTED_ERROR_ROW = /^((?:tests|src)\/[^(\s]+)\(\d+,\d+\): error TS\d+:/

export function countTypeErrors(tscOutput) {
  const counts = new Map()
  for (const line of tscOutput.split(/\r?\n/)) {
    const match = COUNTED_ERROR_ROW.exec(line)
    if (match) {
      counts.set(match[1], (counts.get(match[1]) ?? 0) + 1)
    }
  }
  return counts
}

export function main(root = process.cwd()) {
  const { output } = runE2eTypecheck({ root })
  return runStrictCheck({
    name: 'e2e-typecheck',
    violations: describeCounts(countTypeErrors(output), 'type error(s)'),
    fix: [output.trimEnd(), 'See the errors with: pnpm typecheck:e2e']
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main())
}
