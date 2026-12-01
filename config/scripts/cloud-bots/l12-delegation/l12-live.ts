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
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { L12_RUNS, runL12, type L12Run } from './l12-driver'
import { createLiveL12Harness } from './l12-live-harness'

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
    out: { type: 'string' }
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
  console.log(`${r} (${host}): ${evidence.ok ? 'PASS' : 'FAIL'}  ${file}`)
  for (const check of evidence.checks.filter((c) => !c.ok)) {
    console.log(`  failed: ${check.name}${check.detail ? ` (${check.detail})` : ''}`)
  }
}
process.exitCode = ok ? 0 : 1
