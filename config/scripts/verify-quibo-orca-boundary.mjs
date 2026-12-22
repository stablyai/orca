import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { findCoreTouches, matchesPathEntry } from './quibo-core-guard.mjs'

const ALLOWLIST = 'config/quibo-orca-hooks-allowlist.txt'
const OVERRIDE_LABEL = 'orca-core-touch-ok'

function readAllowlist(cwd, base) {
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' })
  // Read from the base so a PR cannot approve its own core edits.
  const text = git('ls-tree', '--name-only', base, '--', ALLOWLIST)
    ? git('show', `${base}:${ALLOWLIST}`)
    : readFileSync(join(cwd, ALLOWLIST), 'utf8')
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
}

/** @returns {string[]} */
export function findBoundaryViolations({ cwd = process.cwd(), base = 'origin/main' } = {}) {
  const { modified, added } = findCoreTouches({ cwd, upstream: base })
  const allowlist = readAllowlist(cwd, base)
  return [...modified, ...added].filter(
    (path) => !allowlist.some((entry) => matchesPathEntry(path, entry))
  )
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const violations = findBoundaryViolations({ base: process.argv[2] })
  const overridden = (process.env.PR_LABELS ?? '').split('\n').includes(OVERRIDE_LABEL)
  if (violations.length === 0) {
    console.log('Orca boundary OK: only Quibo-owned paths and approved hooks changed.')
  } else {
    console.log(`Files changed outside Quibo-owned paths and ${ALLOWLIST}: ${violations.length}`)
    violations.forEach((path) => console.log(`  ${path}`))
    if (overridden) {
      console.log(`Allowed by the ${OVERRIDE_LABEL} label.`)
    } else {
      console.error(
        `Move the change into a Quibo-owned path (see docs/quibo/GIT.md), or add the ${OVERRIDE_LABEL} label and re-run this job.`
      )
      process.exitCode = 1
    }
  }
}
