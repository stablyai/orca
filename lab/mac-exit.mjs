/** SCRATCH: does the published daemon end on SIGTERM? Direct child and launchd job, early and settled. */
import { spawn, spawnSync, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
const bin = process.argv[2]
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const uid = process.getuid()
const alive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const arms = []
for (const how of ['direct', 'launchd']) {
  for (const settle of [100, 3000]) {
    for (const watch of [true, false]) {
      for (const signal of ['SIGTERM', 'SIGINT']) {
        arms.push({ how, settle, watch, signal, done: 0, hung: 0, ms: [] })
      }
    }
  }
}
let samples = 0
for (let i = 0; i < 6; i++) {
  for (const arm of arms) {
    const home = fs.mkdtempSync('/tmp/orca-x-')
    const dir = path.join(home, 'daemon')
    fs.mkdirSync(dir, { mode: 0o700 })
    fs.mkdirSync(path.join(home, 'logs'))
    const log = path.join(home, 'logs', 'daemon.log')
    const args = [
      '--orca-internal-child',
      'daemon-entry',
      '--socket',
      `${dir}/d.sock`,
      '--token',
      `${dir}/d.token`,
      '--pid-record',
      `${dir}/d.pid`,
      '--launch-nonce',
      randomUUID(),
      '--entry-path',
      bin,
      '--app-version',
      '1.4.324',
      '--spawner-exec-path',
      bin,
      ...(arm.watch ? ['--login-session-watch'] : []),
      '--log-file',
      log
    ]
    const env = {
      ...process.env,
      ORCA_USER_DATA_PATH: home,
      ORCA_PROVIDER_HOST: '1',
      BUN_OPTIONS: '--smol',
      ORCA_APP_RESOURCES_PATH: path.join(path.dirname(bin), '..', 'Resources'),
      ORCA_TERMINAL_HOST_BIN: path.join(path.dirname(bin), 'orca-terminal-host'),
      ORCA_TELEMETRY_DISABLED: '1',
      DO_NOT_TRACK: '1'
    }
    const label = `lab.exit.${i}.${randomUUID().slice(0, 8)}`
    if (arm.how === 'direct') {
      spawn(bin, args, { env, stdio: 'ignore', cwd: home, detached: true })
    } else {
      const plist = `${home}/job.plist`
      fs.writeFileSync(
        `${home}/job.json`,
        JSON.stringify({
          Label: label,
          ProgramArguments: [bin, ...args],
          EnvironmentVariables: {
            PATH: env.PATH,
            HOME: env.HOME,
            ORCA_USER_DATA_PATH: home,
            ORCA_PROVIDER_HOST: '1',
            BUN_OPTIONS: '--smol',
            ORCA_APP_RESOURCES_PATH: path.join(path.dirname(bin), '..', 'Resources'),
            ORCA_TERMINAL_HOST_BIN: path.join(path.dirname(bin), 'orca-terminal-host')
          },
          WorkingDirectory: home,
          RunAtLoad: true,
          KeepAlive: false,
          AbandonProcessGroup: true,
          ProcessType: 'Interactive'
        })
      )
      execFileSync('plutil', ['-convert', 'xml1', '-o', plist, `${home}/job.json`])
      let ok = false
      for (const domain of [`gui/${uid}`, `user/${uid}`]) {
        if (spawnSync('launchctl', ['bootstrap', domain, plist]).status === 0) {
          ok = true
          arm.domain = domain
          break
        }
      }
      if (!ok) {
        throw new Error('launchd refused the job')
      }
    }
    let pid = 0
    for (let k = 0; k < 400; k++) {
      const l = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : ''
      const ready = l.split('\n').find((x) => x.includes('"event":"ready"'))
      if (ready) {
        pid = JSON.parse(ready).pid
        break
      }
      await sleep(25)
    }
    if (!pid) {
      throw new Error(`not ready: ${fs.existsSync(log) && fs.readFileSync(log, 'utf8')}`)
    }
    await sleep(arm.settle)
    const t = performance.now()
    process.kill(pid, arm.signal)
    while (alive(pid) && performance.now() - t < 7000) {
      await sleep(10)
    }
    arm.done++
    arm.ms.push(Math.round(performance.now() - t))
    if (alive(pid)) {
      arm.hung++
      if (samples++ < 5) {
        console.log(
          `HUNG ${JSON.stringify({ ...arm, ms: undefined, pid })}\n${fs.readFileSync(log, 'utf8').split('\n').slice(-6).join('\n')}`
        )
        console.log(
          spawnSync('ps', ['-o', 'pid,ppid,stat,wchan,etime,command', '-p', String(pid)], {
            encoding: 'utf8'
          }).stdout
        )
        console.log(
          (
            spawnSync('sudo', ['sample', String(pid), '2'], { encoding: 'utf8' }).stdout ?? ''
          ).slice(0, 16000)
        )
      }
      process.kill(pid, 'SIGKILL')
      await sleep(300)
    }
    if (arm.how === 'launchd') {
      spawnSync('launchctl', ['bootout', `${arm.domain}/${label}`])
    }
  }
}
for (const a of arms) {
  console.log(
    `RESULT ${a.how} ${a.domain ?? ''} settle=${a.settle} watch=${a.watch} ${a.signal}: hung ${a.hung}/${a.done} ms ${a.ms.join(',')}`
  )
}
