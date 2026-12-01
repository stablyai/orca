// L12 live runs R1–R4 (TRACKER L12) against dev Sandbox Control. The in-memory rehearsal is
// l12-driver.test.ts; run this only once the L12 prerequisites P1–P6 hold.
//
//   pnpm exec tsx config/scripts/cloud-bots/l12-delegation/l12-live.ts \
//     --runs R1,R3,R4 --host desktop --orca <orca CLI of the build under test> \
//     --from <coordinator terminal handle> --repo <repo selector> --clone <that repo's clone> \
//     --db <the host's orchestration.db> --sc-url <dev Sandbox Control URL> \
//     --sc-token-cmd '<prints the user's sandbox token>' \
//     --host-stop-cmd '<quits the host>' --host-start-cmd '<starts it again>' --out <evidence dir>
//
// R2 is the same with --host orcad --environment <paired orcad name>, and that host's clone and db.
// Evidence is one redacted JSON file per run in --out. The exit code is 1 when any check fails.
// --clone must be a clone of stablyai/orca-bots-scratch (workers push branches there); the branches
// they pushed are listed at the end and deleted with --cleanup-branches. The shell commands passed
// here are trusted operator input and run as given.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { L12_RUNS, runL12, type L12Run } from './l12-driver'
import { assertL12Scratch, createLiveL12Harness, deleteL12PushedBranches } from './l12-live-harness'

const { values } = parseArgs({
  options: {
    runs: { type: 'string', default: 'R1,R3,R4' },
    host: { type: 'string', default: 'desktop' },
    orca: { type: 'string', default: 'orca' },
    environment: { type: 'string' },
    from: { type: 'string' },
    repo: { type: 'string' },
    clone: { type: 'string' },
    db: { type: 'string' },
    'sc-url': { type: 'string' },
    'sc-token-cmd': { type: 'string' },
    'host-stop-cmd': { type: 'string' },
    'host-start-cmd': { type: 'string' },
    spec: { type: 'string', default: 'add pilot/l12.txt' },
    'worker-timeout-min': { type: 'string', default: '45' },
    'settle-timeout-min': { type: 'string', default: '5' },
    'host-timeout-min': { type: 'string', default: '3' },
    out: { type: 'string' },
    'cleanup-branches': { type: 'boolean', default: false }
  }
})

function required(name: keyof typeof values): string {
  const value = values[name]
  if (typeof value !== 'string' || !value) {
    throw new Error(`--${name} is required.`)
  }
  return value
}

const scUrl = new URL(required('sc-url'))
// Dev or staging only (the service's own name says so, as orca-sandbox-control-dev does); never production.
const service = scUrl.hostname.split('.')[0] ?? ''
if (/(^|-)prod(uction)?(-|$)/.test(service)) {
  throw new Error(`--sc-url ${scUrl.hostname} is production; L12 never runs there.`)
}
if (
  !/(^|-)(dev|staging)(-|$)/.test(service) &&
  !['localhost', '127.0.0.1'].includes(scUrl.hostname)
) {
  throw new Error(`--sc-url ${scUrl.hostname} is not a dev or staging Sandbox Control.`)
}
const host = required('host')
if (host !== 'desktop' && host !== 'orcad') {
  throw new Error('--host is desktop or orcad.')
}
const runs = required('runs')
  .split(',')
  .map((r) => r.trim())
for (const r of runs) {
  if (!(L12_RUNS as readonly string[]).includes(r)) {
    throw new Error(`Unknown run ${r}; pick from ${L12_RUNS.join(', ')}.`)
  }
}
const minutes = (name: keyof typeof values) => Number(required(name)) * 60_000
const out = required('out')
mkdirSync(out, { recursive: true })

const { swept } = await assertL12Scratch(required('clone'))
if (swept.length > 0) {
  console.log(`Removed scratch refs left by an earlier run: ${swept.join(', ')}`)
}

const harness = createLiveL12Harness({
  host,
  orca: required('orca'),
  environment: values.environment,
  from: required('from'),
  clone: required('clone'),
  db: required('db'),
  scUrl: scUrl.toString(),
  scTokenCmd: required('sc-token-cmd'),
  hostStopCmd: required('host-stop-cmd'),
  hostStartCmd: required('host-start-cmd'),
  hostTimeoutMs: minutes('host-timeout-min')
})

let ok = true
const pushed: string[] = []
for (const r of runs as L12Run[]) {
  const evidence = await runL12(r, harness, {
    repo: required('repo'),
    spec: required('spec'),
    workerTimeoutMs: minutes('worker-timeout-min'),
    settleTimeoutMs: minutes('settle-timeout-min'),
    pollMs: 10_000
  })
  const file = join(out, `${r}-${host}-${new Date().toISOString().replace(/[:.]/g, '')}.json`)
  writeFileSync(file, `${JSON.stringify(evidence, null, 2)}\n`)
  ok &&= evidence.ok
  pushed.push(...evidence.pushedBranches)
  console.log(`${r} (${host}): ${evidence.ok ? 'PASS' : 'FAIL'}  ${file}`)
  for (const check of evidence.checks.filter((c) => !c.ok)) {
    console.log(`  failed: ${check.name}${check.detail ? ` (${check.detail})` : ''}`)
  }
}
if (pushed.length > 0) {
  console.log(`Branches workers pushed to the scratch repository: ${pushed.join(', ')}`)
  if (values['cleanup-branches']) {
    await deleteL12PushedBranches(required('clone'), pushed)
    console.log('Deleted them.')
  } else {
    console.log(
      'Kept as evidence; rerun with --cleanup-branches or delete them by hand once reviewed.'
    )
  }
}
process.exitCode = ok ? 0 : 1
