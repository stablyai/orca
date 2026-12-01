// L12 live runs R1–R4 (TRACKER L12) against dev Sandbox Control, and the branch cleanup after them.
// The in-memory rehearsal is l12-driver.test.ts. The runbook is RUNBOOK.md beside this file.
//
//   L12_LIVE_GO=1 pnpm exec tsx config/scripts/cloud-bots/l12-delegation/l12-live.ts run ...
//   pnpm exec tsx config/scripts/cloud-bots/l12-delegation/l12-live.ts cleanup-branches \
//     --clone <scratch clone> --evidence <run files...> [--apply]
//
// `run` refuses unless L12_LIVE_GO=1, the target is stablyai/orca-bots-scratch by name and GitHub id,
// and --sc-url is a dev or staging Sandbox Control. The shell commands it is given are trusted operator
// input and run as given. The exit code is 1 when any check fails.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { L12_RUNS, runL12, type L12Run } from './l12-driver'
import { createLiveL12Harness, resolveL12RepoPath } from './l12-live-harness'
import { cleanupL12Branches, ghRepoRead, l12CleanupPlan, verifyL12Target } from './l12-scratch-pin'

const [command, ...rest] = process.argv.slice(2)
const { values, positionals } = parseArgs({
  args: rest,
  allowPositionals: true,
  options: {
    runs: { type: 'string', default: 'R1,R3,R4' },
    host: { type: 'string', default: 'desktop' },
    orca: { type: 'string', default: 'orca' },
    environment: { type: 'string' },
    account: { type: 'string' },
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
    evidence: { type: 'string', multiple: true },
    apply: { type: 'boolean', default: false }
  }
})

function required(name: keyof typeof values): string {
  const value = values[name]
  if (typeof value !== 'string' || !value) {
    throw new Error(`--${name} is required.`)
  }
  return value
}

function devScUrl(): URL {
  const url = new URL(required('sc-url'))
  // The service's own name says dev or staging, as orca-sandbox-control-dev does; never production.
  const service = url.hostname.split('.')[0] ?? ''
  if (/(^|-)prod(uction)?(-|$)/.test(service)) {
    throw new Error(`--sc-url ${url.hostname} is production; L12 never runs there.`)
  }
  if (
    !/(^|-)(dev|staging)(-|$)/.test(service) &&
    !['localhost', '127.0.0.1'].includes(url.hostname)
  ) {
    throw new Error(`--sc-url ${url.hostname} is not a dev or staging Sandbox Control.`)
  }
  return url
}

async function runCommand(): Promise<boolean> {
  if (process.env.L12_LIVE_GO !== '1') {
    // Checked again with the rest of the target pin; this one comes before any call to the host.
    throw new Error('Set L12_LIVE_GO=1 to run L12 live; it starts real workers in Orca Cloud.')
  }
  const scUrl = devScUrl()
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
  const target = { orca: required('orca'), environment: values.environment }
  const { swept } = await verifyL12Target({
    clone: required('clone'),
    repoPath: await resolveL12RepoPath(target, required('repo')),
    env: process.env,
    readGitHub: ghRepoRead
  })
  if (swept.length > 0) {
    console.log(`Removed scratch refs left by an earlier run: ${swept.join(', ')}`)
  }
  const minutes = (name: keyof typeof values) => Number(required(name)) * 60_000
  const out = required('out')
  mkdirSync(out, { recursive: true })
  const harness = createLiveL12Harness({
    host,
    ...target,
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
      account: required('account'),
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
    if (evidence.pushedBranches.length > 0) {
      console.log(`  pushed: ${evidence.pushedBranches.join(', ')} (cleanup-branches removes them)`)
    }
  }
  return ok
}

/** Dry unless --apply; deletes only the branches the given evidence files' attempts pushed. */
async function cleanupCommand(): Promise<boolean> {
  const files = [...(values.evidence ?? []), ...positionals]
  if (files.length === 0) {
    throw new Error('--evidence <run file> is required (one or more).')
  }
  const clone = required('clone')
  await verifyL12Target({ clone, repoPath: clone, env: process.env, readGitHub: ghRepoRead })
  const branches = l12CleanupPlan(files)
  const result = await cleanupL12Branches({ clone, branches, apply: values.apply === true })
  const record = { at: new Date().toISOString(), apply: values.apply === true, files, ...result }
  console.log(JSON.stringify(record, null, 2))
  if (values.out) {
    mkdirSync(values.out, { recursive: true })
    writeFileSync(
      join(values.out, `cleanup-${record.at.replace(/[:.]/g, '')}.json`),
      `${JSON.stringify(record, null, 2)}\n`
    )
  }
  return true
}

if (command === 'run') {
  process.exitCode = (await runCommand()) ? 0 : 1
} else if (command === 'cleanup-branches') {
  process.exitCode = (await cleanupCommand()) ? 0 : 1
} else {
  throw new Error(
    'Usage: l12-live.ts run ... | cleanup-branches --clone <path> --evidence <file...> [--apply]'
  )
}
