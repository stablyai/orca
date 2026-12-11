// Switch-on e2e lane: proof from the processes themselves that each kind the job runs took the main-owned path.
// Processes a spec launched with its own setting (`override`) are left out.
// The log is written by tests/layout-owner-e2e/helpers/layout-owner-build.ts; kinds are a comma list.
import { existsSync, readFileSync } from 'node:fs'

const [logPath, kindList] = process.argv.slice(2)
const kinds = (kindList ?? '').split(',').filter(Boolean)
const records = existsSync(logPath)
  ? readFileSync(logPath, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line))
  : []
const problems = []
for (const kind of kinds) {
  const runs = records.filter((record) => record.kind === kind && !record.override)
  const onMain = runs.filter((record) => record.owner === 'main').length
  console.log(`${kind}: ${onMain} of ${runs.length} checked processes on main`)
  if (onMain === 0) {
    problems.push(`no ${kind} process reported the main-owned layout path`)
  } else if (onMain < runs.length) {
    problems.push(
      `${runs.length - onMain} ${kind} processes launched with the run's setting are not on main`
    )
  }
}
if (problems.length > 0) {
  console.error(problems.join('\n'))
  process.exit(1)
}
