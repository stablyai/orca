// LAB ONLY. The programs that got smaller: the CLI, a plugin's worker and the terminal service on Bun.
import * as fs from 'node:fs'
import { join } from 'node:path'
import * as L from './lib.mjs'
import { cmd, node, gen, make, askPid, send, contents } from './steps.mjs'
const { need, until, j, sleep, WIN, MAC } = L
const RES = MAC ? join(L.APP, 'Contents/Resources') : join(L.APP, 'resources')
const LAUNCHER = join(RES, 'bin', WIN ? 'orca.exe' : MAC ? 'orca' : 'orca-ide')
const BIN = WIN ? 'orca-runtime.exe' : 'orca-runtime'
const own = (o) => join(o.ud, 'runtime/bun-aot', o.version)
const compiled = (o) =>
  [join(RES, 'runtime/bun-aot', BIN), join(own(o), BIN)].find((f) => fs.existsSync(f))
const run = (o, program, args, extra = {}) => {
  const env = { ...o.env, ...extra, ORCA_USER_DATA_PATH: o.ud }
  delete env.ORCA_E2E_USER_DATA_DIR
  delete env.ORCA_E2E_HOME_DIR
  const r = L.sh(program, args, { env, cwd: o.proj, timeout: 90000 })
  return { status: r.status, out: r.stdout ?? '', err: `${r.stderr ?? ''}${r.error ?? ''}` }
}
const good = (r, what) => {
  need(r.status === 0, `${what}: exit ${r.status} ${r.out.slice(0, 500)} ${r.err.slice(0, 500)}`)
  return r.out
}
const ready = (o) =>
  until(
    'the compiled CLI is switched on',
    () => compiled(o) && fs.existsSync(join(own(o), '.cli-enabled')),
    300000,
    1000
  )
/** Through the launcher a user has, and the compiled program by itself, so no fallback can hide it. */
export const cliStarts = async (o, T) => {
  await ready(o)
  const program = compiled(o)
  const direct = (...a) =>
    run(o, program, ['--orca-internal-child', 'cli', ...a], {
      ORCA_CLI_ELECTRON_EXECUTABLE: L.EXE,
      ORCA_CLI_APP_ROOT: join(RES, 'app.asar.unpacked'),
      ORCA_APP_RESOURCES_PATH: RES
    })
  const seen = { program, bytes: fs.statSync(program).size }
  for (const [name, f] of [
    ['launcher', (...a) => run(o, LAUNCHER, a)],
    ['compiled', direct]
  ]) {
    seen[name] = good(f('--version'), `${name} --version`).trim().slice(0, 80)
    need(seen[name].includes(o.version), `${name} says ${seen[name]}, the app is ${o.version}`)
    good(f('status', '--json'), `${name} status`)
    need(good(f('terminal', 'list', '--json'), `${name} list`).includes(T.a.tabId), `${name}: tab`)
  }
  return seen
}
/** Orca's own starter plugin with a worker; the worker adds to a number it keeps. */
export const pluginStarts = async (o, total) => {
  const dir = join(o.x, 'counter'),
    cli = (...a) => run(o, LAUNCHER, ['plugin', ...a])
  if (!fs.existsSync(dir)) {
    good(cli('create', dir, '--template', 'worker-panel', '--json'), 'create')
    good(cli('system', 'on', '--json'), 'system on')
    const ask = cli('dev', 'load', dir, '--json')
    const print = /ap\d+-[\w-]+/.exec(ask.out + ask.err)?.[0]
    need(print, `no approval asked: ${j(ask)}`)
    good(cli('dev', 'load', dir, '--approve', print, '--json'), 'load')
  }
  const answer = good(
    cli('dev', 'request', dir, 'counter.add', '--data', '{"by":1}', '--json'),
    'request'
  )
  const got = +(/"total":\s*(\d+)/.exec(answer)?.[1] ?? 0)
  need(got === total, `the worker answered ${answer.slice(0, 500)}, expected ${total}`)
  const worker = L.procs().find((p) => /plugin-host-entry/.test(p.cmd ?? ''))
  need(worker, 'no worker process')
  const kind = /orca-internal-child/.test(worker.cmd) ? 'compiled' : 'node'
  need(kind === 'compiled', `the worker runs on ${kind}: ${worker.cmd.slice(0, 300)}`)
  return { total: got, kind }
}
/** The public policy keeps the terminal service on Node, so a profile of its own switches it to Bun. */
export const bunServiceStarts = async (id) => {
  const o = new L.Orca(L.newProfile(`${id}-d`))
  const helpers = Object.fromEntries(
    ['linux-daemon-v4', 'windows-daemon-v4'].map((h) => [h, { rolloutPercent: 100 }])
  )
  for (const c of ['stable', 'next']) {
    fs.writeFileSync(
      join(o.ud, `bun-aot-staged-helpers-policy-${c}.json`),
      JSON.stringify({ revision: 99, helpers })
    )
  }
  try {
    await o.open()
    await ready(o)
    if (o.daemons()[0]?.kind !== 'bun') {
      // The first start had no compiled program yet; the next service takes it.
      const old = o.daemons()
      await o.quit()
      old.forEach((d) => L.kill(d.pid))
      await o.open()
    }
    await sleep(3000)
    const T = await make(o, 'a')
    const first = o.daemons()
    need(first.length === 1 && first[0].kind === 'bun', `service ${j(first)}`)
    await send(o, T, cmd(node, gen, 'fixed', o.x))
    await sleep(3000)
    need(!(await o.quit()).forced, 'the app did not quit')
    await o.open()
    await sleep(4000)
    need((await askPid(o, T)) === T.pid, 'the shell was replaced')
    const kept = (await contents(o, T.tabId)).lines.filter((l) => /^fixed \d+ /.test(l[0])).length
    need(kept === 300, `${kept} of 300 lines`)
    const again = o.daemons()
    need(again.length === 1 && again[0].pid === first[0].pid, `service ${j(again)}`)
    need(!(await o.quit()).forced, 'the app did not quit')
    await sleep(20000)
    const left = o.leftover()
    need(!left.length && o.daemons().length === 1, `left over ${j(left)} ${j(o.daemons())}`)
    return { service: again[0], kept }
  } catch (e) {
    await o.shot(`${id}-bun-service`)
    fs.writeFileSync(join(process.env.OUT, `${id}-d-app.log`), o.log.slice(-1e6))
    throw e
  } finally {
    o.destroy()
  }
}
