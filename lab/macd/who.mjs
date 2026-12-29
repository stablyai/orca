// SCRATCH, CI only: which program macOS holds responsible for a terminal of a forked daemon, with the app open and after it quit.
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import {
  grant,
  privacyRows,
  promptsSince
} from '../../config/scripts/runtime-verification/macos-launchd-daemon/macos-privacy-states.mjs'
const sh = (c) => spawnSync('/bin/bash', ['-c', c], { encoding: 'utf8' }).stdout.trim()
export async function whoIsResponsible({ direct = 'forked', LAB, proof, app, assets, say, verdict }) {
  const scratch = join(LAB, 'privacy'),
    installed = join(scratch, 'installed', 'Orca.app'),
    probe = join(scratch, 'probe'),
    domain = `gui/${process.getuid()}`
  mkdirSync(join(scratch, 'installed'), { recursive: true })
  execFileSync('/usr/bin/swiftc', [
    '-O',
    '-o',
    probe,
    'config/scripts/runtime-verification/macos-launchd-daemon/macos-privacy-probe.swift'
  ])
  execFileSync('/bin/cp', ['-cR', app, installed])
  grant(scratch, installed)
  const rows = privacyRows()
  const startedAt = new Date(Date.now() - 1_000)
  const outside = await askOutside({ scratch, probe, domain })
  for (let round = 1; round <= 3; round++) {
    await oneRound({
      LAB,
      scratch,
      installed,
      probe,
      domain,
      proof,
      assets,
      say,
      verdict,
      outside,
      direct,
      round
    })
  }
  const prompts = promptsSince(startedAt)
  verdict(prompts === '', 'no permission question was asked', prompts)
  verdict(
    JSON.stringify(privacyRows()) === JSON.stringify(rows),
    'no permission entry was added or changed'
  )
}
/** The control: the same probe as its own job, with no Orca above it, must get other answers. */
async function askOutside({ scratch, probe, domain }) {
  const job = join(scratch, 'outside.plist'),
    answer = join(scratch, 'outside.json')
  writeFileSync(
    job,
    JSON.stringify({
      Label: 'orca-lab-outside',
      ProgramArguments: [probe],
      RunAtLoad: true,
      StandardOutPath: answer
    })
  )
  execFileSync('/usr/bin/plutil', ['-convert', 'xml1', job])
  execFileSync('/bin/launchctl', ['bootstrap', domain, job])
  await delay(10_000)
  sh(`/bin/launchctl bootout ${domain}/orca-lab-outside`)
  return JSON.parse(readFileSync(answer, 'utf8'))
}
async function oneRound({
  LAB,
  scratch,
  installed,
  probe,
  domain,
  proof,
  assets,
  say,
  verdict,
  outside,
  direct,
  round
}) {
  const seen = {}
  for (const state of ['launchd', direct]) {
    const report = join(LAB, `who-${state}-${round}.json`),
      job = join(scratch, `who-${state}-${round}.plist`),
      label = `orca-who-${state}-${round}`
    rmSync(report, { force: true })
    writeFileSync(
      job,
      JSON.stringify({
        Label: label,
        ProgramArguments: [
          join(installed, 'Contents/MacOS/Orca'),
          proof,
          installed,
          `who-${state}`,
          report
        ],
        EnvironmentVariables: {
          ORCA_PRIVACY_PROBE: probe,
          ORCA_PROOF_ASSETS: assets,
          RUNNER_TEMP: scratch,
          PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
          ELECTRON_RUN_AS_NODE: '1'
        },
        RunAtLoad: true,
        AbandonProcessGroup: true,
        StandardOutPath: join(LAB, `who-${state}-${round}.log`),
        StandardErrorPath: join(LAB, `who-${state}-${round}.log`)
      })
    )
    execFileSync('/usr/bin/plutil', ['-convert', 'xml1', job])
    execFileSync('/bin/launchctl', ['bootstrap', domain, job])
    for (let i = 0; i < 300 && !existsSync(report); i++) {
      await delay(1000)
    }
    const { who, error } = existsSync(report)
      ? JSON.parse(readFileSync(report, 'utf8'))
      : { error: 'no report' }
    if (!who) {
      verdict(false, `${state}: the terminal answers`, error)
      continue
    }
    for (let i = 0; i < 60 && !existsSync(who.after); i++) {
      await delay(1000)
    }
    const after = existsSync(who.after) ? JSON.parse(readFileSync(who.after, 'utf8')) : null
    writeFileSync(join(LAB, `who-${state}-${round}-after.json`), JSON.stringify(after, null, 2))
    seen[state] = { who, after }
    say(
      `${state}: fork reason ${who.fork}; launchd job ${who.launchd || 'none'}; signed as ${who.code.identifier}; ${who.command.slice(0, 200)}`
    )
    say(`${state}, app open: responsible ${who.during.responsible}`)
    say(
      `${state}, app gone (${sh(`/bin/launchctl print ${domain}/${label} | grep -m1 state`)}): responsible ${after ? after.responsible || 'NOBODY' : 'no answer'}`
    )
    if (Number.isInteger(who.daemonPid) && who.daemonPid > 100) {
      process.kill(who.daemonPid, 'SIGTERM')
    }
    sh(`/bin/launchctl bootout ${domain}/${label}`)
  }
  const { launchd, [direct]: forked } = seen
  if (!launchd || !forked) {
    return
  }
  verdict(forked.who.fork === (direct === 'deadline' ? 'deadline' : 'prepare-failed'), 'the forced start is a fork', forked.who.fork)
  verdict(forked.who.code.identifier === launchd.who.code.identifier && forked.who.code.requirement === launchd.who.code.requirement, 'same signature identity', forked.who.code.requirement)
  const differ = (a, b) =>
    Object.keys(a)
      .filter((k) => a[k] !== b?.[k])
      .map((k) => `${k}: ${a[k]} -> ${b?.[k]}`)
      .join(', ')
  for (const [name, answer] of [
    ['fork, app open', forked.who.during],
    ['fork, app gone', forked.after],
    ['launchd, app gone', launchd.after]
  ]) {
    const d = differ(launchd.who.during.decisions, answer?.decisions)
    verdict(!d, `${name}: the same decisions as the launchd daemon with the app open`, d)
  }
  const control = differ(forked.after?.decisions ?? {}, outside.decisions)
  verdict(control, 'control: the same probe outside Orca gets other answers', control)
}
