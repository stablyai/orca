/* Scratch, never merged. node proof.mjs <case>: one crash or one stop of the packaged app's Bun terminal daemon. */
import fs from 'node:fs'
import * as d from './drive.mjs'
const { step, run, sleep, must, until, sh } = d
const { CASE, APP_A, APP_B } = process.env
const DIR = `${d.UD}/daemon`
const runs = () =>
  fs.existsSync(DIR)
    ? fs
        .readdirSync(DIR)
        .filter((f) => f.startsWith('bun-daemon-run-'))
        .map((f) => {
          try {
            return JSON.parse(fs.readFileSync(`${DIR}/${f}`, 'utf8'))
          } catch {
            return { torn: f }
          }
        })
    : []
const gone = (pid) => {
  try {
    const s = fs.readFileSync(`/proc/${pid}/stat`, 'utf8')
    return / Z /.test(s.slice(s.lastIndexOf(')'), s.lastIndexOf(')') + 5))
  } catch {
    return true
  }
}
const one = () => {
  const l = d.daemon().list
  return l.length === 1 && l[0]
}
const other = (pid, ms = 60000) =>
  until(
    'another daemon',
    () => {
      const x = one()
      return x && x.pid !== pid && x
    },
    ms
  )
const open = async () => {
  await d.start()
  await d.openProject.quick()
  await sleep(2500)
  await d.clear()
}
const usable = async () => {
  await d.newTerminal(1500)
  must(/^\d+:/.test(await run('true', 30000)), 'no shell')
}
const units = (pid) => /0::(.*)/.exec(fs.readFileSync(`/proc/${pid}/cgroup`, 'utf8'))[1]
const lab = { before: null }
const live = async (n) => {
  await open()
  await run('true')
  await d.newTerminal(800)
  await run('true')
  await d.newTerminal(800)
  await run('true')
  lab.before = d.wantArm('bun')
  n.before = lab.before.pid
  n.scope = units(lab.before.pid).split('/').at(-1)
  must(d.pids().split(' ').length >= 3, 'fewer than 3 shells')
  n.run = runs()
  if (!process.env.CONTROL) {
    must(n.run.length === 1 && n.run[0].pid === lab.before.pid, 'the run file is not the daemon’s')
  }
  must(!d.markers(), `marker ${d.markers()}`)
}
const stopAll = async () => {
  for (const p of d.daemon().list) {
    process.kill(p.pid, 'SIGTERM')
  }
  await until('daemon gone', () => d.daemon().list.length === 0, 30000)
  d.stopDaemon()
}
const counted = async (n, reason = 'crashed') => {
  const x = await other(lab.before.pid)
  n.next = `${x.kind}:${x.pid}`
  await usable()
  n.marker = d.markers()
  n.log = d
    .daemonLines()
    .filter((l) => /crash|answer|Node/.test(l))
    .slice(-3)
  if (process.env.CONTROL) {
    must(x.kind === 'bun' && !n.marker, `control: ${n.next} ${n.marker}`)
    return
  }
  must(x.kind === 'node', `next daemon is ${n.next}`)
  must(n.marker.includes(`linux-daemon-v4.marker=jit_daemon_${reason}`), `marker: ${n.marker}`)
  await d.quit()
  await stopAll()
  await open()
  await usable()
  const y = one()
  n.afterRestart = `${y.kind}:${y.pid}`
  must(y.kind === 'node' && y.pid !== x.pid, `after a restart ${n.afterRestart}`)
  must(runs().length === 0, 'run file left')
}
/** The daemon now running must be on Bun, and so must a fresh one. */
const notCounted = async (n) => {
  await usable()
  const x = one()
  n.next = `${x.kind}:${x.pid}`
  n.marker = d.markers()
  n.runs = runs().map((r) => r.pid)
  must(!n.marker, `marker: ${n.marker}`)
  must(x.kind === 'bun', `next daemon is ${n.next}`)
  must(n.runs.length === 1 && n.runs[0] === x.pid, `run files ${n.runs}`)
}
const kill = async (n, sig) => {
  const { pid } = lab.before
  n.shells = d.pids().split(' ').length
  process.kill(pid, sig)
  await until('it ends', () => gone(pid), 20000, 20)
}
const cases = {
  kill: async (n) => {
    await live(n)
    await kill(n, 'SIGKILL')
    await counted(n)
  },
  segv: async (n) => {
    await live(n)
    await kill(n, 'SIGSEGV')
    await counted(n)
  },
  oom: async (n) => {
    await live(n)
    must(n.scope.endsWith('.scope'), `no scope: ${n.scope}`)
    n.events = () => sh(`cat /sys/fs/cgroup${n.cg}/memory.events`, false)
    n.cg = units(lab.before.pid)
    sh(`systemctl --user set-property --runtime ${n.scope} MemorySwapMax=0 MemoryMax=6M`)
    const { pid } = lab.before
    for (let i = 0; i < 40 && !gone(pid); i++) {
      if (i % 5 === 0) {
        await d.type('seq 1 200000').catch(() => {})
      }
      await sleep(500)
    }
    must(gone(pid), 'the kernel did not kill it')
    n.kernel = sh(`sudo dmesg | grep -iE "killed process ${pid}|oom.*${pid}" | tail -2`, false)
    must(n.kernel, 'no out-of-memory line for it')
    delete n.events
    await counted(n)
  },
  closed: async (n) => {
    await live(n)
    await d.quit()
    must(!gone(lab.before.pid), 'ended with the app')
    await kill(n, 'SIGKILL')
    await sleep(3000)
    await open()
    await counted(n)
  },
  adopted: async (n) => {
    await live(n)
    await d.quit()
    await open()
    must(one().pid === lab.before.pid, 'not adopted')
    await run('true')
    await kill(n, 'SIGKILL')
    await counted(n)
  },
  hung: async (n) => {
    await live(n)
    await d.quit()
    process.kill(lab.before.pid, 'SIGSTOP')
    try {
      // The app waits about 36 s for a daemon that does not answer, on Node and in 1.4.324 too.
      const t = Date.now()
      await d.start()
      await d.openProject.quick().catch(() => {})
      await until('a prompt', async () => /\$/.test(await d.screen()), 90000)
      n.promptMs = Date.now() - t
      await d.clear()
      n.at = one() && `${one().kind}:${one().pid}`
      await counted(n, 'hung')
    } finally {
      try {
        process.kill(lab.before.pid, 'SIGCONT')
      } catch {}
    }
  },
  term: async (n) => {
    await live(n)
    await kill(n, 'SIGTERM')
    await other(lab.before.pid)
    await notCounted(n)
  },
  restart: async (n) => {
    await live(n)
    let r = await d.api('window.api.pty.management.restart()')
    n.reply = [r]
    if (r.adoptedNonce) {
      r = await d.api('window.api.pty.management.restart(arg)', r.adoptedNonce)
      n.reply.push(r)
    }
    must(r.success, JSON.stringify(n.reply))
    await other(lab.before.pid)
    await notCounted(n)
  },
  reopen: async (n) => {
    await live(n)
    await d.quit()
    await open()
    must(one().pid === lab.before.pid, 'another daemon')
    await notCounted(n)
    await d.quit()
    await stopAll()
    await open()
    await notCounted(n)
    must(one().pid !== lab.before.pid, 'same daemon')
  },
  idle: async (n) => {
    await live(n)
    for (let i = 0; i < 6 && (await d.tabs().count()); i++) {
      await d.type('exit')
      await sleep(1200)
      await d.clear()
    }
    await d.quit()
    const t = Date.now()
    await until('it stops by itself', () => gone(lab.before.pid), 300000, 500)
    n.idleMs = Date.now() - t
    must(runs().length === 0, 'run file left')
    await open()
    await notCounted(n)
  },
  switch: async (n) => {
    await live(n)
    await d.quit()
    d.policy('node')
    await open()
    n.off = one().kind
    await d.quit()
    await stopAll()
    await open()
    await usable()
    must(one().kind === 'node', 'off has no effect')
    await d.quit()
    await stopAll()
    d.policy('bun')
    await open()
    await notCounted(n)
  },
  update: async (n) => {
    await live(n)
    const sh0 = d.pids()
    await d.quit()
    d.setApp(APP_B)
    await open()
    const x = await other(lab.before.pid)
    n.handed = x.exe
    await until('the old one ends', () => gone(lab.before.pid), 60000)
    must(d.pids() === sh0, `shells ${sh0} / ${d.pids()}`)
    await notCounted(n)
    n.version = sh(`tr '\\0' ' ' < /proc/${x.pid}/cmdline | grep -o 'app-version [^ ]*'`)
    must(n.version.endsWith('1.4.326'), n.version)
  },
  /** A crash found only after an update belongs to the old version: the new one stays on Bun. */
  updatecrash: async (n) => {
    await live(n)
    await d.quit()
    await kill(n, 'SIGKILL')
    await sleep(3000)
    d.setApp(APP_B)
    await open()
    await usable()
    const x = one()
    n.next = `${x.kind}:${x.pid}`
    n.marker = d.markers()
    must(x.kind === 'bun', `next daemon is ${n.next}`)
    must(
      n.marker.includes('1.4.325.linux-daemon-v4.marker=jit_daemon_crashed'),
      `marker: ${n.marker}`
    )
    must(!n.marker.includes('1.4.326.'), `marker: ${n.marker}`)
    must(runs().length === 1 && runs()[0].pid === x.pid, 'run file')
  },
  scopes: async (n) => {
    await live(n)
    await d.quit()
    sh(`systemctl --user stop ${n.scope}`)
    await until('it ends', () => gone(lab.before.pid))
    d.stopDaemon()
    await open()
    await notCounted(n)
  },
  signout: async (n) => {
    await live(n)
    await d.quit()
    const u = process.getuid()
    sh(`sudo systemctl stop user@${u}.service`)
    must(gone(lab.before.pid), 'it outlived the user manager')
    n.left = runs().length
    sh(`sudo systemctl start user@${u}.service`)
    await sleep(2000)
    d.stopDaemon()
    await open()
    await notCounted(n)
  },
  reboot: async (n) => {
    await live(n)
    await d.quit()
    await kill(n, 'SIGKILL')
    d.stopDaemon()
    must(runs().length === 1, 'no run file')
    fs.writeFileSync('/tmp/boot-id', '11111111-2222-4333-8444-555555555555\n')
    sh('sudo mount --bind /tmp/boot-id /proc/sys/kernel/random/boot_id')
    try {
      await open()
      await notCounted(n)
      await d.quit()
      await stopAll()
    } finally {
      sh('sudo umount /proc/sys/kernel/random/boot_id')
    }
  },
  sleep: async (n) => {
    await live(n)
    const all = d
      .procs()
      .filter((p) => p.cmd.includes(d.UD) || p.exe.startsWith(d.APP.replace(/\/[^/]*$/, '')))
      .map((p) => p.pid)
    n.frozen = all.length
    all.forEach((p) => process.kill(p, 'SIGSTOP'))
    await sleep(60000)
    all.forEach((p) => {
      try {
        process.kill(p, 'SIGCONT')
      } catch {}
    })
    await sleep(8000)
    must(one().pid === lab.before.pid, 'another daemon')
    await notCounted(n)
  }
}
d.setApp(APP_A)
d.profile()
d.policy('bun')
await step(CASE, cases[CASE])
if (!d.results[0].ok) {
  console.log(d.daemonLines().join('\n'))
  d.keepLogs(CASE)
}
await d.quit().catch(() => {})
d.stopDaemon()
process.exit(d.results[0].ok ? 0 : 1)
