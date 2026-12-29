// SCRATCH, CI only: the published, signed Mac terminal daemon with the published app. run.mjs <identity|proof|privacy|cold|performance>
import { execFileSync, spawnSync } from 'node:child_process'
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'
import { build } from 'esbuild'
import { whoIsResponsible } from './who.mjs'
import { packDaemonJitAsset } from '../../config/scripts/desktop-build/daemon-jit-release-asset.mjs'
import { provePrivacyAcrossUpdates } from '../../config/scripts/runtime-verification/macos-launchd-daemon/macos-privacy-states.mjs'
if (process.platform !== 'darwin' || process.env.GITHUB_ACTIONS !== 'true') {
  throw new Error('CI only')
}
const require = createRequire(import.meta.url)
const jitHost = require('../../config/scripts/macos/terminal-host-bundle/macos-daemon-jit-host-bundle.cjs')
const root = resolve(import.meta.dirname, '../..'),
  LAB = process.env.LAB,
  { arch } = process,
  OLD = '1.4.324',
  NEW = process.env.NEW
const DL = join(LAB, 'dl'),
  out = join(LAB, 'results.txt'),
  asset = `orca-daemon-runtime-darwin-${arch}.zst`
const read = (p, a, o = {}) => execFileSync(p, a, { encoding: 'utf8', maxBuffer: 1 << 28, ...o })
const all = (p, a) => {
  const r = spawnSync(p, a, { encoding: 'utf8' })
  return `${r.stdout}${r.stderr}`.trim() + (r.status ? `\n(exit ${r.status})` : '')
}
const say = (...a) => {
  console.log(...a)
  appendFileSync(out, `${a.join(' ')}\n`)
}
let bad = 0
const verdict = (ok, name, detail = '') => {
  if (!ok) {
    bad++
  }
  say(
    `${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` | ${String(detail).replaceAll('\n', ' / ').slice(0, 900)}` : ''}`
  )
}
const app = (v) => join(LAB, 'apps', v, 'Orca.app')
const helper = (v) => join(app(v), 'Contents/Helpers/Orca Agents.app')
const bunHelper = (v) => join(LAB, 'bun', v, 'Orca Agents.app')
const sha = (algo, file, enc) => createHash(algo).update(readFileSync(file)).digest(enc)
function unpack() {
  for (const v of [OLD, NEW]) {
    if (!existsSync(app(v))) {
      mkdirSync(join(LAB, 'apps', v), { recursive: true })
      read('/usr/bin/ditto', [
        '-x',
        '-k',
        join(DL, v, `Orca-${v}${arch === 'arm64' ? '-arm64' : ''}-mac.zip`),
        join(LAB, 'apps', v)
      ])
    }
    if (!existsSync(bunHelper(v))) {
      mkdirSync(join(LAB, 'bun', v), { recursive: true })
      const tar = join(LAB, 'bun', `${v}.tar`)
      writeFileSync(tar, zstdDecompressSync(readFileSync(join(DL, v, asset))))
      read('/usr/bin/tar', ['-xf', tar, '-C', join(LAB, 'bun', v)])
    }
  }
}
function identity() {
  const v = NEW,
    d = join(DL, v),
    field = (t, n) => new RegExp(`^${n}=(.*)$`, 'm').exec(t)?.[1]
  const sums = readFileSync(join(d, `${asset}.sha256`), 'utf8')
    .trim()
    .split('\n')
    .map((l) => l.split(/\s+/)[0])
  verdict(sha('sha256', join(d, asset), 'hex') === sums[0], 'sha256 of the packed file', sums[0])
  verdict(
    sha('sha256', join(LAB, 'bun', `${v}.tar`), 'hex') === sums[1],
    'sha256 of the unpacked file',
    sums[1]
  )
  const dr = all('/usr/bin/codesign', ['-d', '-r-', app(v)])
    .split('designated => ')[1]
    ?.split('\n')[0]
    .trim()
  say('designated requirement:', dr)
  const drOf = (p) =>
    all('/usr/bin/codesign', ['-d', '-r-', p]).split('designated => ')[1]?.split('\n')[0].trim()
  for (const [name, p] of [
    ['app', app(v)],
    ['node helper', helper(v)],
    ['bun helper', bunHelper(v)]
  ]) {
    verdict(
      Boolean(dr) && drOf(p) === drOf(app(OLD)),
      `${name}: designated requirement of ${OLD}`,
      drOf(p)
    )
  }
  const info = {}
  for (const [name, p] of [
    ['app', app(v)],
    ['node helper', helper(v)],
    ['bun helper', bunHelper(v)]
  ]) {
    const det = all('/usr/bin/codesign', ['-dvvv', p])
    info[name] = {
      id: field(det, 'Identifier'),
      team: field(det, 'TeamIdentifier'),
      auth: field(det, 'Authority'),
      flags: /flags=(\S+)/.exec(det)?.[1],
      time: field(det, 'Timestamp')
    }
    say(name, JSON.stringify(info[name]))
    const s = spawnSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', '--verbose=2', p], {
      encoding: 'utf8'
    })
    verdict(
      s.status === 0,
      `${name}: codesign --verify --deep --strict`,
      s.stderr.split('\n').slice(-3).join(' ')
    )
    const n = spawnSync(
      '/usr/bin/codesign',
      ['--verify', '--deep', '--strict', '--check-notarization', '-R', `=(${dr}) and notarized`, p],
      { encoding: 'utf8' }
    )
    verdict(n.status === 0, `${name}: meets the app's requirement and is notarized`, n.stderr)
    const g = all('/usr/sbin/spctl', ['-a', '-vv', '-t', 'exec', p])
    verdict(/accepted/.test(g) && /Notarized Developer ID/.test(g), `${name}: gatekeeper`, g)
    say(
      `${name}: staple:`,
      all('/usr/bin/xcrun', ['stapler', 'validate', p]).split('\n').slice(-2).join(' ')
    )
    for (const m of ['MacOS/Orca Agents', 'MacOS/orca-terminal-host', 'MacOS/orca-process-query']) {
      if (name !== 'app') {
        const t = all('/usr/bin/codesign', ['-dvvv', join(p, 'Contents', m)])
        say(
          `  ${m}: ${field(t, 'Identifier')} ${field(t, 'TeamIdentifier')} ${/flags=(\S+)/.exec(t)?.[1]}`
        )
      }
    }
  }
  verdict(
    info.app.team === info['bun helper'].team &&
      info['node helper'].team === info.app.team &&
      info.app.team !== 'not set',
    'same team',
    info.app.team
  )
  verdict(
    Object.values(info).every((i) => i.id === 'com.stablyai.orca'),
    'same identifier'
  )
  const ent = (p) =>
    all('/usr/bin/codesign', ['-d', '--entitlements', '-', '--xml', p])
      .split('\n')
      .filter((l) => l.includes('<plist') || l.includes('<key>'))
      .join('')
  const norm = (p) =>
    [...ent(p).matchAll(/<key>([^<]+)<\/key>\s*(<[^>]+>(?:[^<]*<\/[^>]+>)?)/g)]
      .map((m) => m[1] + m[2])
      .sort()
      .join('\n')
  say('entitlements:', norm(helper(v)).replaceAll('\n', ' ; '))
  verdict(
    norm(helper(v)) !== '' && norm(helper(v)) === norm(bunHelper(v)),
    'bun and node helper have the same entitlements and values',
    norm(bunHelper(v))
  )
  // `stapler validate` registers the bundle it reads, and later parts check that no helper is registered.
  for (const p of [app(v), helper(v), bunHelper(v)]) {
    all(
      '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister',
      ['-u', p]
    )
  }
  const uuid = (p) => all('/usr/bin/dwarfdump', ['--uuid', p]).split(' ')[1]
  verdict(
    new Set([
      uuid(join(app(v), 'Contents/MacOS/Orca')),
      uuid(join(helper(v), 'Contents/MacOS/Orca Agents')),
      uuid(join(bunHelper(v), 'Contents/MacOS/Orca Agents'))
    ]).size === 1,
    'same executable UUID',
    uuid(join(app(v), 'Contents/MacOS/Orca'))
  )
  try {
    jitHost.verifyMacDaemonJitHost({
      nodeHelper: helper(v),
      bundle: bunHelper(v),
      arch,
      expectedTeamId: info.app.team
    })
    verdict(true, "the release's own comparison of both helpers")
  } catch (e) {
    verdict(false, "the release's own comparison of both helpers", e.message)
  }
}
/** Only what can be made from the published files: nobody here can sign as Orca. */
function assets() {
  const dir = join(LAB, 'assets')
  if (existsSync(dir)) {
    return dir
  }
  const good = join(dir, 'good')
  mkdirSync(good, { recursive: true })
  for (const f of [asset, `${asset}.sha256`]) {
    cpSync(join(DL, NEW, f), join(good, f))
  }
  const older = join(dir, 'older')
  mkdirSync(older)
  for (const f of [asset, `${asset}.sha256`]) {
    cpSync(join(DL, OLD, f), join(older, f))
  }
  const pack = (name, bundle) => {
    const tar = join(LAB, `${name}.tar`)
    jitHost.archiveMacDaemonJitHost(bundle, tar)
    packDaemonJitAsset(tar, join(dir, name))
    rmSync(tar)
  }
  const change = (name, edit) => {
    const b = join(LAB, 'altered', name, 'Orca Agents.app')
    mkdirSync(join(b, '..'), { recursive: true })
    read('/bin/cp', ['-cR', bunHelper(NEW), b])
    edit(b)
    pack(name, b)
  }
  const flip = (file) => {
    const t = /sectname __text\n[^]*?size (0x[0-9a-f]+)\n\s+offset (\d+)/.exec(
      read('/usr/bin/otool', ['-l', file])
    )
    const b = readFileSync(file)
    b[Number(t[2]) + Math.floor(Number(t[1]) / 2)] ^= 0xff
    writeFileSync(file, b)
  }
  change('altered', (b) => flip(join(b, 'Contents/MacOS/Orca Agents')))
  change('altered-nested', (b) => flip(join(b, 'Contents/MacOS/orca-terminal-host')))
  change('altered-info', (b) =>
    read('/usr/bin/plutil', [
      '-replace',
      'LSUIElement',
      '-bool',
      'false',
      join(b, 'Contents/Info.plist')
    ])
  )
  change('ad-hoc', (b) =>
    read('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', b], { stdio: 'ignore' })
  )
  pack('not-jit', helper(NEW))
  return dir
}
async function bundleProof(fixed = false, slow = false) {
  const proof = join(LAB, fixed ? 'proof-fixed.cjs' : slow ? 'proof-slow.cjs' : 'proof.cjs')
  await build({
    entryPoints: [
      join(root, 'config/scripts/runtime-verification/macos-launchd-daemon/launchd-daemon-proof.ts')
    ],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
    plugins: slow
      ? [
          {
            name: 'slow',
            setup: (b) =>
              b.onLoad({ filter: /macos-daemon-launchd\.ts$/ }, (a) => ({
                contents: readFileSync(fixed ? a.path.replace('.ts', '.keep.ts') : a.path, 'utf8').replace(
                  "'/bin/launchctl'",
                  JSON.stringify(join(LAB, 'launchctl'))
                ),
                resolveDir: join(a.path, '..'),
                loader: 'ts'
              }))
          }
        ]
      : [],
    outfile: proof,
    logLevel: 'error'
  })
  return proof
}
function phase(proof, name) {
  const log = join(LAB, `phase-${name}.txt`),
    report = join(LAB, `phase-${name}.json`)
  const r = spawnSync(join(app(NEW), 'Contents/MacOS/Orca'), [proof, app(NEW), name, report], {
    encoding: 'utf8',
    maxBuffer: 1 << 28,
    timeout: 9_600_000,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      ORCA_PROOF_ASSETS: assets(),
      ORCA_PROOF_RAN_MARKER: join(LAB, 'ran'),
      RUNNER_TEMP: process.env.RUNNER_TEMP
    }
  })
  appendFileSync(log, `${r.stdout}\n${r.stderr}\n`)
  const ok = r.status === 0
  verdict(
    ok,
    `phase ${name}`,
    ok
      ? `${(r.stdout.match(/ ok: /g) ?? []).length} checks`
      : `exit ${r.status} ${r.signal ?? ''} ${(`${r.stdout}\n${r.stderr}`.match(/.*(?:FAILED|Error:).*/g) ?? []).slice(0, 4).join(' ')}`
  )
  return r.stdout ?? ''
}
unpack()
const what = process.argv[2]
say(
  `#### ${what} on macOS ${read('/usr/bin/sw_vers', ['-productVersion']).trim()} ${arch}, ${read('/usr/sbin/sysctl', ['-n', 'machdep.cpu.brand_string']).trim()}`
)
if (what === 'identity') {
  identity()
} else {
  const proof = await bundleProof()
  if (what === 'registered') {
    const LS =
      '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister'
    const list = () =>
      all('/bin/sh', [
        '-c',
        `${LS} -dump Bundle | grep '^path:.*Orca' | sed 's/  */ /g; s/ (0x.*//' | sort`
      ])
    let known = list()
    const step = (name) => {
      const now = list()
      const added = now.split('\n').filter((l) => l && !known.includes(l))
      say(`[who] ${name}: ${added.length ? added.join(' ; ') : 'registers nothing'}`)
      known = now
    }
    say(`[who] at the start: ${known || 'nothing'}`)
    const o = phase(proof, 'registered')
    for (const l of o.match(/^(?:\[registered\]|    path).*$/gm) ?? []) {
      say(l)
    }
    step('after the crashes')
    // The commands of the identity part, one at a time.
    for (const [n, p] of [
      ['app', app(NEW)],
      ['node helper', helper(NEW)],
      ['bun helper', bunHelper(NEW)]
    ]) {
      for (const [c, a] of [
        ['/usr/bin/codesign', ['-dvvv', p]],
        ['/usr/bin/codesign', ['--verify', '--deep', '--strict', p]],
        ['/usr/bin/codesign', ['--verify', '--strict', '--check-notarization', '-R=notarized', p]],
        ['/usr/sbin/spctl', ['-a', '-vv', '-t', 'exec', p]],
        ['/usr/bin/xcrun', ['stapler', 'validate', p]]
      ]) {
        all(c, a)
        spawnSync('/bin/sleep', ['2'])
        step(`${n}: ${c.split('/').at(-1)} ${a[0]}`)
      }
    }
    for (const p of [
      'trust',
      'delivery',
      'lifecycle',
      'strike-planted',
      'crash-kill',
      'crash-segv'
    ]) {
      phase(proof, p)
      step(`phase ${p}`)
    }
  } else if (what === 'proof') {
    for (const p of [
      'trust',
      'delivery',
      'lifecycle',
      'strike-planted',
      'crash-kill',
      'crash-segv'
    ]) {
      const o = phase(proof, p)
      for (const l of o.match(/^\[(?:strike|proof \+[^\]]*\] ok: Node answers).*$/gm) ?? []) {
        say('  ', l)
      }
    }
  } else if (what === 'slowctl') {
    say(all('/bin/cp', ['lab/macd/slow-launchctl.sh', join(LAB, 'launchctl')]) || 'stand-in ready')
    process.env.KEEP = '0'
    const head = phase(await bundleProof(false, true), 'slowctl')
    process.env.KEEP = '1'
    const o = phase(await bundleProof(true, true), 'slowctl')
    const read = (tag, from = o, as = tag) => [...from.matchAll(new RegExp(`^${tag} (.*)$`, 'gm'))].map((x) => (say(`${as} ${x[1]}`), JSON.parse(x[1])))
    const was = read('LATE', head, 'LATE-HEAD'), late = read('LATE'), after = read('SLOW')
    say(`1ba8aee34f5: "Restart terminals" after a very late job works in ${was.filter((r) => r.restart && !r.restart.error).length} of ${was.length}`)
    const none = (rows, n, f, name, d = '') => {
      const bad = rows.filter((r) => { try { return f(r) } catch { return true } })
      verdict(rows.length === n && !bad.length, name, `${rows.length} of ${n} starts ${d} ${bad.map((r) => `${r.what}, ${r.runtime} ${r.round}`).join('; ')}`)
    }
    const told = (r) => (/never/.test(r.what) ? 'never sent' : /no answer/.test(r.what) ? 'reached launchd 0' : 'late bootstrap')
    none(after, 20, (r) => !r.held.some((l) => l.startsWith(told(r))), 'every start met the hang it is named after')
    none(after, 20, (r) => r.failedMs || !r.terminal || r.readyMs > 55_000, 'every start gives a working terminal within 55 s', `slowest ${Math.max(...after.map((r) => r.readyMs ?? 0))} ms`)
    none(after, 20, (r) => r.daemons20sLater !== 1 || r.sameStillServes !== true, '20 s later exactly one daemon runs and the same terminal answers')
    none(after, 20, (r) => /never reaches/.test(r.what) && r.countedAgainstBun.length, 'a Bun that never ran is not counted as failed')
    const forked = late.filter((r) => /fork serves/.test(r.what))
    none(forked, 6, (r) => r.launchd || !r.servedBeforeLate || !r.held.includes('late bootstrap 0') || !(r.lateServicesSeen.length || [...(r.launchdSaysAtOnce ?? []), ...r.launchdSays].some((l) => /runs = [1-9]/.test(l))), 'very late: the fork served first, then launchd took and ran the late job')
    none(late, 9, (r) => !r.servedBeforeLate || !r.held.some((l) => l.startsWith('late bootstrap')), 'very late: the late request came while the fallback served')
    none(late, 9, (r) => r.error || !r.sameTerminal, 'very late: the fallback and its terminal survive')
    none(late, 9, (r) => r.daemonsAfter.length !== 1 || Number(r.daemonsAfter[0]) !== r.servingPid, 'very late: the late service is gone by itself, only the fallback is left')
    none(late, 9, (r) => !r.nextStart.samePid || !r.nextStart.sameTerminal || r.daemonsAfterNextStart.length !== 1, 'very late: the next app start reconnects to that terminal, one daemon')
    none(forked, 6, (r) => !r.launchdSays.some((l) => /state = not running, runs = 1, last exit code = 20/.test(l)), 'very late: the late service really ran and ended itself with code 20, endpoint occupied')
    none(late, 9, (r) => r.restart.error || r.restart.readyMs > 55_000 || r.restart.daemons !== 1 || !r.restart.sameTerminal, 'very late: "Restart terminals" then gives a working terminal and one daemon')
    none(late, 9, (r) => r.countedAgainstBun.length, 'very late: a Bun that never ran is not counted as failed')
  } else if (what === 'cold') {
    for (let i = 0; i < 12; i++) {
      for (const r of i % 2 ? ['bun-jit', 'node'] : ['node', 'bun-jit']) {
        const o = phase(proof, `cold-${r}`)
        say('  ', /^\[cold\].*$/m.exec(o)?.[0] ?? 'no numbers')
      }
    }
  } else if (['moves', 'tail', 'forks'].includes(what)) {
    const o = phase(proof, what)
    for (const l of o.match(/^\[(?:moves|tail|forks)\].*$/gm) ?? []) {
      say(l)
    }
    if (what === 'forks') {
      const rows = [...o.matchAll(/^\[forks\] (.*)$/gm)].map((m) => JSON.parse(m[1]))
      const none = rows.filter((r) => r.failed)
      verdict(
        rows.length > 0 && !none.length,
        `every one of ${rows.length} starts gives a daemon`,
        none.map((r) => `${r.kind} round ${r.round}: ${r.failed} after ${r.failedMs} ms`).join('; ')
      )
      await whoIsResponsible({ LAB, proof, app: app(NEW), assets: assets(), say, verdict })
    }
  } else if (what === 'direct') {
    const o = phase(proof, 'young')
    for (const l of o.match(/^\[young\].*$/gm) ?? []) {
      say('  ', l)
    }
  } else if (what === 'performance') {
    const o = phase(proof, 'performance')
    for (const l of o.match(/^\[(?:load|idle)\].*$/gm) ?? []) {
      say('  ', l)
    }
  } else if (what === 'privacy') {
    process.env.ORCA_PROOF_ASSETS = assets()
    const scratch = join(LAB, 'privacy')
    mkdirSync(scratch, { recursive: true })
    try {
      await provePrivacyAcrossUpdates({
        scratch,
        proof,
        released: app(OLD),
        next: app(NEW)
      })
      verdict(true, `privacy across ${OLD}, ${NEW}, Bun, fallback and rollback`)
    } catch (e) {
      verdict(false, 'privacy across updates', e.stack)
    }
    for (const f of readdirSync(scratch).filter((f) => /^privacy-.*\.(json|log)$/.test(f))) {
      cpSync(join(scratch, f), join(LAB, `${f}.txt`))
    }
  }
}
say(
  'registered helpers at the end:',
  all('/bin/sh', [
    '-c',
    "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -dump Bundle | grep '^path: .*/Orca Agents.app' | sed 's/  */ /g'"
  ])
)
say(`${what}: ${bad ? `${bad} FAILED` : 'all passed'}`)
process.exit(bad ? 1 : 0)
