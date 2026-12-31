// SCRATCH, CI only: rule HANG. BASE and FIX are two checkouts of the repo, bundled apart.
import { execFileSync, spawnSync } from 'node:child_process'
import { appendFileSync, cpSync, existsSync, mkdirSync, rmSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { build } from 'esbuild'
import { readFileSync } from 'node:fs'
import { silent } from './silent.mjs'
const PROOF = 'config/scripts/runtime-verification/macos-launchd-daemon'
const LAST = ['start restart works']
const ROWS = {
  'A closed': ['prepare start open:2 freeze', 'start restart works'],
  'B open': ['prepare start open:2 freeze restart works'],
  'C no terminal': ['prepare start open:1 close freeze restart works'],
  'D by itself': ['prepare start open:1 close freeze', 'start works'],
  'E healthy': ['prepare start open:2 restart works'],
  'F recovered': ['prepare start open:2 freeze wait:60000 thaw wait:3000 restart works'],
  'G recovered': ['prepare start open:2 freeze', 'start thaw wait:3000 restart works']
}
const HUNG = 'ABC'
export async function bundle(root, commit, out) {
  const src = `${out}-src`
  if (!existsSync(src)) {
    execFileSync('git', ['worktree', 'add', '--detach', src, commit], {
      cwd: root,
      stdio: 'inherit'
    })
    symlinkSync(join(root, 'node_modules'), join(src, 'node_modules'))
    rmSync(join(src, PROOF), { recursive: true, force: true })
    cpSync(join(root, PROOF), join(src, PROOF), { recursive: true })
  }
  await build({
    entryPoints: [join(src, PROOF, 'launchd-hang-restart-proof.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['electron', '*.node'],
    logLevel: 'error',
    outfile: `${out}.cjs`,
    plugins: [
      {
        name: 'slot',
        setup: (b) =>
          b.onLoad({ filter: /macos\/macos-daemon-launchd\.ts$/ }, (a) => {
            const text = readFileSync(a.path, 'utf8')
            const from =
              '  // Old-job retirement must leave enough time for bootstrap and readiness.\n'
            const to =
              '  // Remove the plist after bootstrap because its inherited environment may contain credentials.\n'
            if (text.split(from).length !== 2 || text.split(to).length !== 2) {
              throw new Error('the slot code moved')
            }
            return {
              contents: text
                .replace(from, `const labLook = Date.now(); globalThis.labSlotLook?.()\n${from}`)
                .replace(
                  to,
                  `{ const slot = { ms: Date.now() - labLook, slot: labelSuffix ?? 'normal', staged: !!options.stagedMacHandover, bun: isBun }; (globalThis.labSlots ??= []).push(slot); console.log('HANG ' + JSON.stringify(['slot', slot])) }\n${to}`
                ),
              loader: 'ts',
              resolveDir: join(a.path, '..')
            }
          })
      },
      {
        name: 'telemetry',
        setup: (b) =>
          b.onLoad({ filter: /src\/main\/telemetry\/client\.ts$/ }, (a) => {
            const text = readFileSync(a.path, 'utf8')
            const from = /(export function track<[^]*?\): boolean \{\n)/
            if (!from.test(text)) {
              throw new Error('track moved')
            }
            return {
              contents: text.replace(
                from,
                "$1  if (name === 'bun_aot_runtime_lifecycle') console.log('HANG ' + JSON.stringify(['event', validate(name, props)]))\n"
              ),
              loader: 'ts',
              resolveDir: join(a.path, '..')
            }
          })
      }
    ]
  })
  return `${out}.cjs`
}
export async function hang({ root, LAB, app, version, say, verdict, commits, older }) {
  const proofs = {}
  if (older) {
    execFileSync('git', ['fetch', '-q', '--depth', '1', 'origin', older.commit], { cwd: root })
    proofs.older = await bundle(root, older.commit, join(LAB, 'hang-older'))
  }
  for (const [arm, commit] of Object.entries(commits)) {
    say(`${arm} is ${commit}`)
    proofs[arm] = await bundle(root, commit, join(LAB, `hang-${arm}`))
  }
  const slow = { base: {}, fix: {} }
  const one = (arm, runtime, name, round, starts) => {
    const profile = join(process.env.RUNNER_TEMP, `hang-${randomBytes(3).toString('hex')}`)
    mkdirSync(profile, { mode: 0o700 })
    const rows = []
    let broke = null
    for (const part of starts) {
      // "older:" steps run as the older Orca: its app, its code, its own terminals, the same profile.
      const isOlder = part.startsWith('older: ')
      const steps = isOlder ? part.slice(7) : part
      const from = isOlder ? older.app : app
      const r = spawnSync(
        join(from, 'Contents/MacOS/Orca'),
        [proofs[isOlder ? 'older' : arm], from, 'hang', join(LAB, 'hang-report.json')],
        {
          encoding: 'utf8',
          maxBuffer: 1 << 28,
          timeout: 400_000,
          env: {
            ...process.env,
            NEW: isOlder ? older.version : version,
            ELECTRON_RUN_AS_NODE: '1',
            ORCA_PROOF_ASSETS: join(LAB, 'assets-hang'),
            HANG_PROFILE: profile,
            HANG_RUNTIME: isOlder ? 'node' : runtime,
            HANG_STATE: isOlder ? 'hang-state-older.json' : 'hang-state.json',
            HANG_STEPS: steps
          }
        }
      )
      appendFileSync(
        join(LAB, 'hang-log.txt'),
        `\n#### ${arm} ${runtime} ${name} ${round}: ${part}\n${r.stdout}\n${r.stderr}\n`
      )
      const got = (r.stdout.match(/^HANG .*$/gm) ?? []).map((l) => JSON.parse(l.slice(5)))
      // Apart from the current app's own rows, so no check mixes the two.
      rows.push(isOlder ? got.map(([what, row]) => [`older-app ${what}`, row]) : got)
      if (r.status !== 0) {
        broke = `exit ${r.status} ${r.signal ?? ''} ${got.find(([w]) => w === 'broke')?.[1] ?? r.stderr.slice(-400)}`
        break
      }
    }
    const left = spawnSync('/usr/bin/pgrep', ['-f', profile], { encoding: 'utf8' })
      .stdout.trim()
      .split('\n')
      .filter(Boolean)
    for (const pid of left) {
      spawnSync('/bin/kill', ['-9', pid])
    }
    for (const l of spawnSync('/bin/launchctl', ['list'], { encoding: 'utf8' }).stdout.match(
      /com\.stablyai\.orca\.terminal\.\S+/g
    ) ?? []) {
      spawnSync('/bin/launchctl', ['remove', l])
    }
    rmSync(profile, { recursive: true, force: true })
    const label = `${arm} ${runtime} ${name} ${round}`
    say(`ROW ${label}: ${JSON.stringify(rows)}`)
    if (broke) {
      verdict(false, `${label}: ran to its end`, broke)
      return null
    }
    const all = rows.flat()
    const pick = (list, what) => list.filter(([w]) => w === what).map(([, v]) => v)
    return { label, all, pick }
  }
  const judge = (r, { counted, byRestart, runtime }) => {
    const { pick } = r
    const works = pick(r.all, 'works')
    const events = pick(r.all, 'event').filter((e) => e.props?.action === 'auto_disabled')
    const wrong = []
    const first = works[0]
    works.forEach((w, i) => {
      if (!w.terminal) {
        wrong.push(`no terminal ${i}`)
      }
      if (!w.identity.startsWith('same signature')) {
        wrong.push(`identity ${i}: ${w.identity}`)
      }
      if (w.runtime !== runtime) {
        wrong.push(`runs on ${w.runtime}, wanted ${runtime} (${i})`)
      }
      if (w.running.length !== 1) {
        wrong.push(`${w.running.length} services (${i})`)
      }
    })
    if (works.length !== 2) {
      wrong.push(`${works.length} of 2 checks`)
    }
    if (!first?.beforeGone) {
      wrong.push('the old service is still there')
    }
    for (const x of pick(r.all, 'restart')) {
      if (!x.result.success) {
        wrong.push(`Restart: ${JSON.stringify(x.result)}`)
      }
    }
    if (pick(r.all, 'marker').at(-1) !== counted) {
      wrong.push(`marker is ${!counted}`)
    }
    if (events.length !== (counted ? 1 : 0)) {
      wrong.push(`${events.length} events`)
    }
    if (counted) {
      const e = events[0]
      if (
        !e?.ok ||
        e.props.error_code !== 'jit_daemon_hung' ||
        (e.props.ended_by_restart ?? false) !== byRestart
      ) {
        wrong.push(`event ${JSON.stringify(e)}`)
      }
    }
    verdict(
      !wrong.length,
      r.label,
      wrong.join('; ') || `${counted ? 'counted' : 'not counted'}, ${runtime}`
    )
  }
  if (process.argv[2] === 'silent') {
    silent({ one, say, verdict })
    return
  }
  const extra = process.env.HANG_EXTRA === '1'
  for (const [name, steps] of Object.entries(ROWS)) {
    const k = name[0]
    for (const arm of Object.keys(commits)) {
      for (const runtime of ['node', 'bun-jit']) {
        // The extra run adds the two rounds that the first run did not give to these arms.
        const full = arm === 'fix' && runtime === 'bun-jit'
        for (let round = extra ? 1 : 0; round < (extra ? (full ? 0 : 3) : full ? 3 : 1); round++) {
          const r = one(arm, runtime, name, round, [...steps, ...LAST])
          if (!r) {
            continue
          }
          const press = r.pick(r.all, 'restart')[0]
          say(
            `TIME ${r.label}: Restart ${k === 'D' ? 'none' : `${press?.tookMs} ms`}, start ${r
              .pick(r.all, 'start')
              .map((s) => s.tookMs)
              .join('/')} ms`
          )
          if (runtime === 'node') {
            slow[arm][name] = k === 'D' ? 0 : press?.tookMs
            judge(r, { counted: false, runtime: 'node' })
          } else if (HUNG.includes(k) && arm === 'fix') {
            judge(r, { counted: true, byRestart: true, runtime: 'node' })
          } else if (k === 'D') {
            judge(r, { counted: true, byRestart: false, runtime: 'node' })
          } else {
            // BASE on A, B, C is the fault itself: Bun again and nothing counted.
            judge(r, { counted: false, runtime: 'bun-jit' })
          }
        }
      }
    }
  }
  for (const name of Object.keys(ROWS)) {
    verdict(
      slow.fix[name] - slow.base[name] <= 1500,
      `Node ${name}: Restart is not slower than before`,
      `${slow.base[name]} -> ${slow.fix[name]} ms`
    )
  }
  if (extra) {
    return
  }
  const fell = new Set()
  for (const ms of [2000, 4000, 6000, 7000, 8000, 9000, 11_000]) {
    const r = one('fix', 'bun-jit', `H late, thawed at ${ms}`, 0, [
      `prepare start open:2 freeze restart:${ms} works`,
      ...LAST
    ])
    if (!r) {
      continue
    }
    const press = r.pick(r.all, 'restart')[0]
    const thaw = press.thawedAtMs ?? Infinity
    const asked = press.attempts.filter((a) => a.main && a.atMs < (press.endedAtMs ?? Infinity))
    asked.forEach((a, i) => thaw >= a.atMs && thaw <= a.atMs + a.tookMs && fell.add(i))
    const counted = /Timeout/.test(asked.at(-1)?.error ?? '')
    say(
      `LATE ${ms}: thawed ${press.thawedAtMs}, ended ${press.endedAtMs}, counted should be ${counted}, ${JSON.stringify(press.attempts)}`
    )
    judge(r, { counted, byRestart: true, runtime: counted ? 'node' : 'bun-jit' })
  }
  verdict(
    fell.has(0) && fell.has(1),
    'H: a thaw fell into the first and into the second attempt',
    [...fell].join(' ')
  )
}
