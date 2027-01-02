/* What an Orca of this install type must run, and what its memory is. KIND: appimage or deb. */
import fs from 'node:fs'
import { spawnSync } from 'node:child_process'
import * as d from './drive.mjs'
export const KIND = process.env.KIND,
  IMG = process.env.APPFILE,
  CACHE = `${d.HOME}/.cache/orca/appimage`
export const root = (cmd) => {
  const r = spawnSync('sudo', ['sh', '-c', cmd], { encoding: 'utf8', timeout: 120000 })
  return { ok: r.status === 0, out: r.stdout.trim(), err: r.stderr.trim() }
}
export const U = `/sys/fs/cgroup/user.slice/user-${process.getuid()}.slice/user@${process.getuid()}.service`
export const cg = (pid) =>
  `/sys/fs/cgroup${fs.readFileSync(`/proc/${pid}/cgroup`, 'utf8').trim().split('::')[1]}`
export const MB = (k) => Math.round(k / 102.4) / 10
/** Finished copies of an AppImage: CACHE/<name>/<key>, with the launcher that the app itself looks for. */
export const copies = () =>
  d
    .sh(
      `ls -d ${CACHE}/*/*/resources/bin/orca-ide ${CACHE}/*/*/resources/bin/orca 2>/dev/null | sed 's,/resources/bin/.*,,' | sort -u`,
      false
    )
    .split('\n')
    .filter((x) => x && !/\/\.(extract|active)/.test(x))
const EXE = {
  appimage: {
    node: /\/orca\/appimage\/[^/]+\/[^/]+\/resources\/node-runtime\/bin\/node$/,
    bun: /\/orca\/appimage\/[^/]+\/[^/]+\/resources\/runtime\/bun-aot\/orca-runtime$/
  },
  deb: {
    node: /^\/opt\/Orca\/orca-ide$/,
    bun: /^\/opt\/Orca\/resources\/runtime\/bun-aot\/orca-runtime$/
  }
}
/** The one terminal daemon; fails unless it is exactly the file this arm and install must run. */
export const right = (arm = d.ARM) => {
  const l = d.daemon().list
  d.must(l.length === 1, `daemons: ${JSON.stringify(l)}`)
  d.must(EXE[KIND][arm === 'bun' ? 'bun' : 'node'].test(l[0].exe), `arm ${arm} runs ${l[0].exe}`)
  return l[0]
}
export const ticks = () => {
  const x = d.daemon(),
    ids = new Set([...x.list, ...x.hosts].map((p) => p.pid))
  return x.all.filter((p) => ids.has(p.pid)).reduce((s, p) => s + p.ticks * 10, 0)
}
const stat = (g) => {
  const o = Object.fromEntries(
    root(`cat ${g}/memory.stat`)
      .out.split('\n')
      .map((l) => l.split(' '))
  )
  return {
    now: MB(+root(`cat ${g}/memory.current`).out / 1024),
    anon: MB(o.anon / 1024),
    file: MB(o.file / 1024),
    mapped: MB(o.file_mapped / 1024),
    slab: MB(o.slab / 1024),
    tables: MB(o.pagetables / 1024)
  }
}
// Shared pages once: PSS splits each page over its users, so the sum over all Orca programs holds it once.
export const read = () => {
  const roots = KIND === 'deb' ? ['/opt/Orca/'] : ['/tmp/.mount_', `${CACHE}/`, IMG]
  const all = JSON.parse(
      spawnSync('sudo', ['python3', '-I', `${d.HERE}/smaps.py`, ...roots], {
        encoding: 'utf8',
        maxBuffer: 1 << 28
      }).stdout
    ),
    by = new Map(all.map((p) => [p.pid, p])),
    dm = right().pid
  const mine = (p) => {
    for (let q = p, i = 0; q && i < 20; q = by.get(q.ppid), i++) {
      if (q.pid === dm || /orca-terminal-host/.test(q.exe)) {
        return true
      }
    }
    return false
  }
  const orca = all.filter((p) => roots.some((r) => p.exe.startsWith(r)))
  const sum = (l) => {
    const o = { n: l.length, ram: 0, swap: 0, own: 0, program: 0, files: 0 }
    for (const p of l) {
      for (const k of ['own', 'program', 'files']) {
        o.ram += p[k].Pss
        o.swap += p[k].SwapPss
        o.own += p[k].Anonymous
      }
      o.program += p.program.Pss - p.program.Pss_Dirty
      o.files += p.files.Pss - p.files.Pss_Dirty
    }
    for (const k of ['ram', 'swap', 'own', 'program', 'files']) {
      o[k] = MB(o[k])
    }
    return o
  }
  const mem = Object.fromEntries(
    fs
      .readFileSync('/proc/meminfo', 'utf8')
      .split('\n')
      .map((l) => l.split(/:\s+/))
      .filter((x) => /^(MemAvailable|MemFree|Slab|PageTables|Cached|AnonPages)$/.test(x[0]))
      .map(([k, v]) => [k, MB(Number.parseInt(v))])
  )
  const service = orca.filter(mine)
  return {
    daemon: sum(orca.filter((p) => p.pid === dm)),
    service: sum(service),
    helpers: sum(orca.filter((p) => !mine(p) && /orca-runtime/.test(p.exe))),
    all: sum(orca),
    group: stat(U),
    machine: mem,
    runs: orca.map(
      (p) =>
        `${p.pid} ${p.exe.split('/').slice(-3).join('/')} ${/internal-child (\S+)/.exec(p.cmd)?.[1] ?? /--type=(\S+)|daemon-entry/.exec(p.cmd)?.[0] ?? ''} ${MB(p.own.Pss + p.program.Pss + p.files.Pss)}`
    )
  }
}
/** With WebGL the text is not in the page. */
const prompt = () =>
  process.env.GPU === '1'
    ? d.sleep(5000)
    : d.until('a prompt', async () => /\$/.test(await d.screen()), 90000, 20)
/** The app once, so that everything a first run makes exists (for an AppImage its copy), then all closed. */
export const firstRun = async (arm = d.ARM) => {
  d.profile()
  d.policy(arm)
  await d.start()
  await d.openProject.quick()
  await prompt()
  const first = d.daemon().list
  if (KIND === 'appimage') {
    await d.until('the copy', () => copies().length > 0, 240000, 500)
  }
  await d.sleep(3000)
  await d.quit()
  d.stopDaemon()
  return {
    first: first.map((x) => x.exe),
    runtime:
      KIND === 'appimage'
        ? d
            .sh(`sha256sum ${copies()[0]}/resources/runtime/bun-aot/orca-runtime`, false)
            .slice(0, 64)
        : undefined,
    copies: KIND === 'appimage' ? copies() : undefined,
    size: d.sh(`du -sm ${CACHE} 2>/dev/null | cut -f1`, false)
  }
}
export const usable = async () => {
  await d.start()
  await d.openProject.quick()
  await prompt()
  return Date.now() - d.app.at
}
/** Process start to the pid file it writes when it answers. */
export const readyMs = () => {
  const dir = `${d.UD}/daemon`,
    x = d.daemon().list[0]
  const pid = fs
    .readdirSync(dir)
    .filter((f) => /^daemon-v\d+\.pid$/.test(f))
    .map((f) => fs.statSync(`${dir}/${f}`).mtimeMs)
    .sort((a, b) => a - b)
    .at(-1)
  return Math.round(
    pid -
      (Date.now() - (+fs.readFileSync('/proc/uptime', 'utf8').split(' ')[0] * 1000 - x.start * 10))
  )
}
export const dropCaches = () => root('sync; echo 3 > /proc/sys/vm/drop_caches')
export const five = async () => {
  await d.clear()
  await d.openProject()
  while ((await d.tabs().count()) < 5) {
    await d.newTerminal(500)
  }
  await d.pick(0)
}
