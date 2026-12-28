// #88425 without mirrored networking: desktop, SSH host and a second Orca share one loopback.
// probe.mjs <checkout> <server template> <label>; needs an SSH user "remote" (key in $QA_KEY) and a user "other".
import { execFileSync } from 'node:child_process'
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const [, , root, template, label, mode] = process.argv
const { _electron } = createRequire(join(root, 'package.json'))('@playwright/test')
const data = mkdtempSync(join(tmpdir(), 'qa-desk-'))
const home = join(data, 'home')
mkdirSync(join(home, '.ssh'), { recursive: true, mode: 0o700 })
copyFileSync(join(process.env.HOME, '.ssh/known_hosts'), join(home, '.ssh/known_hosts'))
const started = Date.now()
const at = () => ((Date.now() - started) / 1000).toFixed(1).padStart(6)
const say = (...parts) => console.log(at(), ...parts)
const as = (user, script) => {
  try {
    return execFileSync('sudo', ['-u', user, '-H', 'bash', '-c', script], {
      encoding: 'utf8',
      timeout: 30_000
    }).trim()
  } catch (error) {
    return `FAILED ${String(error.stderr ?? error.message).slice(0, 300)}`
  }
}
const root_ = (script) => {
  try {
    return execFileSync('sudo', ['bash', '-c', script], { encoding: 'utf8', timeout: 30_000 }).trim()
  } catch (error) {
    return `FAILED ${String(error.stderr ?? error.message).slice(0, 300)}`
  }
}
const until = async (what, ms, check) => {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const value = await check()
    if (value) {
      return value
    }
    await sleep(1000)
  }
  throw new Error(`timed out: ${what}`)
}

// The first owner of 6768 accepts and never answers, as a dropped mirrored connect would look.
const held = new Set()
const silent = createServer((socket) => {
  held.add(socket)
  socket.on('error', () => {})
  socket.on('close', () => held.delete(socket))
})
await new Promise((resolve) => silent.listen(6768, '127.0.0.1', resolve))

const app = await _electron.launch({
  args: [
    '--no-sandbox',
    '--disable-gpu',
    '--disable-gpu-sandbox',
    '--disable-dev-shm-usage',
    '--in-process-gpu',
    root
  ],
  env: {
    PATH: process.env.PATH,
    DISPLAY: process.env.DISPLAY,
    XAUTHORITY: process.env.XAUTHORITY,
    HOME: home,
    USERPROFILE: home,
    TMPDIR: tmpdir(),
    NODE_ENV: 'development',
    ORCA_BACKGROUND_LAUNCH: '1',
    ORCA_E2E_HEADLESS: '1',
    ORCA_E2E_USER_DATA_DIR: data,
    ORCA_E2E_HOME_DIR: home,
    ORCA_E2E_RUNTIME_WS_PORT: '7100',
    ORCA_ORCAD_TEMPLATE_PATH: template
  }
})
const log = (chunk) => {
  appendFileSync(`desktop-${label}.log`, chunk)
  for (const line of String(chunk).split('\n')) {
    if (/\[ssh\]|managed|\[runtime-env/i.test(line)) {
      console.log(at(), '  desktop:', line.slice(0, 260))
    }
  }
}
app.process().stdout.on('data', log)
app.process().stderr.on('data', log)

let failed = true
try {
  const page = await app.firstWindow({ timeout: 120_000 })
  await page.waitForFunction(() => Boolean(window.api?.ssh), null, { timeout: 60_000 })
  const target = await page.evaluate(
    (identityFile) =>
      window.api.ssh.addTarget({
        target: { label: 'host', host: '127.0.0.1', port: 22, username: 'remote', identityFile }
      }),
    process.env.QA_KEY
  )
  const targetId = target.target?.id ?? target.id
  say('connect', JSON.stringify(await page.evaluate((id) => window.api.ssh.connect({ targetId: id }), targetId)).slice(0, 300))

  const look = () =>
    page.evaluate(async () => {
      const [snapshot] = await window.api.runtimeEnvironments.getStatusSnapshots()
      return snapshot
        ? `${snapshot.verification}/${snapshot.blockedReason ?? '-'}/${snapshot.transport}/${snapshot.remoteControl?.lastError ?? '-'}`
        : 'none'
    })
  const usable = (state) => state.startsWith('verified/') && state.includes('/ready/')
  await until('a verified managed server', 240_000, async () => {
    await page.evaluate(async () => {
      const [environment] = await window.api.runtimeEnvironments.list()
      if (environment) {
        await window.api.runtimeEnvironments.getStatus({ selector: environment.id, timeoutMs: 15_000 })
      }
    })
    const state = await look()
    say('state', state)
    await sleep(2000)
    return usable(state)
  })
  const metadata = '~/.orca/orca-runtime.json'
  const port = as('remote', `grep -o '127.0.0.1:[0-9]*' ${metadata} | head -1`)
  const pid = as('remote', `grep -o '"pid":[ ]*[0-9]*' ${metadata} | head -1 | grep -o '[0-9]*'`)
  say('SERVER', port, 'pid', pid, '| tunnel', root_("ss -Htnp state established | grep -c sshd || true"))

  if (!/^127\.0\.0\.1:\d+$/.test(port) || !/^\d+$/.test(pid)) {
    throw new Error('the server published no port or pid')
  }
  const command = root_(`tr '\\0' '\\n' < /proc/${pid}/cmdline`).split('\n')
  say('command', command.join(' ').slice(0, 300))

  // What an update leaves for a moment: the server runs, neither file names its port.
  const slot = as('remote', `for f in $(find ~ -name .orcad-readiness -size +0c); do echo $f; done | head -1`)
  say('hide', slot, as('remote', `mv ${metadata} /tmp/rt.json && cp -p ${slot} /tmp/ready && : > ${slot}; echo ok`))
  if (!root_(`test -s ${slot} || test -e /home/remote/.orca/orca-runtime.json || echo hidden`).includes('hidden')) {
    throw new Error('the port files are not hidden')
  }
  root_('pkill -u remote sshd || true; pkill -u remote -x sshd-session || true')
  say('SSH connection cut')

  await until('a tunnel on the guessed port', 180_000, async () => {
    const state = await look()
    say('state', state, '| waiting on 6768:', held.size)
    await sleep(2000)
    return held.size > 0
  })
  // Let the 15 s identity check of the new tunnel run out.
  await sleep(40_000)
  say('state', await look())

  const slotDir = slot.replace('/.orcad-readiness', '')
  root_(`mkdir -p /home/other/o && cp -rL ${slotDir} /home/other/o/slot && chown -R other /home/other`)
  root_(`mkdir -p /home/other/rt && cp -L ${command[0]} /home/other/rt/node && chown -R other /home/other/rt`)
  // The same command as the first server, from a copy, as another user and without its launch environment.
  const args = command.slice(1).map((part) => part.replaceAll(slotDir, '/home/other/o/slot'))
  args[args.indexOf('--port') + 1] = '6768'
  if (command.indexOf('--port') === -1) {
    throw new Error('the server command names no port')
  }
  say('second server', args.join(' '))
  for (const socket of held) {
    socket.destroy()
  }
  await new Promise((resolve) => silent.close(resolve))
  root_(`cd /home/other/o/slot && sudo -u other env -i HOME=/home/other PATH=/usr/bin:/bin setsid nohup /home/other/rt/node ${args.map((part) => `'${part}'`).join(' ')} > /tmp/second.log 2>&1 < /dev/null & sleep 1; echo`)
  await until('the second Orca on 6768', 60_000, async () => root_("ss -Hltn 'sport = :6768'").includes('6768')).catch((error) => {
    say(root_('head -c 1500 /tmp/second.log'))
    throw error
  })
  say('SECOND ORCA answers on 6768')

  const seen = []
  const watch = async (ms) => {
    const end = Date.now() + ms
    while (Date.now() < end) {
      const state = await look()
      if (seen.at(-1) !== state) {
        seen.push(state)
        say('state', state)
      }
      if (usable(state)) {
        return true
      }
      await sleep(1000)
    }
    return false
  }
  if (root_('test -e /home/remote/.orca/orca-runtime.json && echo back').includes('back')) {
    throw new Error('the server wrote its port file again')
  }
  await watch(mode === 'disconnect' ? 150_000 : 90_000)
  if (mode === 'disconnect') {
    await page.evaluate((id) => window.api.ssh.disconnect({ targetId: id }), targetId)
    say('USER DISCONNECTED')
    await sleep(3000)
    root_(`mv /tmp/rt.json /home/remote/.orca/orca-runtime.json; cat /tmp/ready > ${slot}`)
    let sessions = 0
    for (let i = 0; i < 120; i++) {
      const count = Number(root_('pgrep -u remote sshd | wc -l'))
      if (count > 0) {
        sessions++
      }
      await sleep(1000)
    }
    say(`VERDICT ${sessions === 0 ? 'PASS' : 'FAIL'} ${label}: after the user's Disconnect ${sessions === 0 ? 'NO SSH session in 120 s' : `SSH session seen in ${sessions} of 120 checks`} | last ${await look()}`)
    failed = false
    throw new Error('done')
  }
  say('RESTORE', as('remote', `mv /tmp/rt.json ${metadata} && cat /tmp/ready > ${slot}; echo ok`), '| server alive', root_(`kill -0 ${pid} && echo yes`))
  const back = await watch(300_000)
  say(`VERDICT ${label === 'main' ? (back ? 'NOT REPRODUCED' : 'FAULT SHOWN') : back ? 'PASS' : 'FAIL'} ${label}: ${back ? 'back without a click' : 'still offline after 5 min'} | last ${seen.at(-1)}`)
  const call = await page.evaluate(async () => {
    const [environment] = await window.api.runtimeEnvironments.list()
    const reply = await window.api.runtimeEnvironments.getStatus({ selector: environment.id, timeoutMs: 20_000 })
    return JSON.stringify(reply).slice(0, 300)
  })
  say('a status call afterwards', call)
  failed = false
} catch (error) {
  if (failed) say(`VERDICT NO RESULT ${label}: setup failed:`, String(error?.stack ?? error).slice(0, 900))
} finally {
  await Promise.race([app.close().catch(() => {}), sleep(15_000)])
  root_('pkill -u remote || true; pkill -u other || true')
}
process.exit(failed ? 2 : 0)
