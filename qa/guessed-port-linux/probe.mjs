// #88425 without mirrored networking: desktop, SSH host and a second Orca share one loopback.
// probe.mjs <checkout> <server template> <node binary> <label> [disconnect]; SSH user "remote" (key in $QA_KEY), user "other".
import { spawn } from 'node:child_process'
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { asRoot, asUser, layOutSecondOrca, openGate, ownerByPort, say, short, startSecondOrca, until } from './second-orca.mjs'

const [, , root, template, node, label, mode] = process.argv
const { _electron } = createRequire(join(root, 'package.json'))('@playwright/test')
const data = mkdtempSync(join(tmpdir(), 'qa-desk-'))
const home = join(data, 'home')
mkdirSync(join(home, '.ssh'), { recursive: true, mode: 0o700 })
copyFileSync(join(process.env.HOME, '.ssh/known_hosts'), join(home, '.ssh/known_hosts'))
const METADATA = '/home/remote/.orca/orca-runtime.json'
let setUp = false
let app = null
let gate = null
let watcher = null

/** Host-side truth: the port file and where the SSH session's forwards lead, printed on change. */
function watchHost() {
  const script = `f=x; t=x; while :; do
    [ -s ${METADATA} ] && nf=present || nf=MISSING
    nt=$(ss -Htnp state established | awk '/"sshd/ && $3 !~ /:22$/ {print $4}' | sort | uniq -c | awk '{print $2"x"$1}' | tr '\\n' ' ')
    [ "$nf" = "$f" ] || { echo "port file $nf"; f=$nf; }
    [ "$nt" = "$t" ] || { echo "tunnel leads to: \${nt:-nothing}"; t=$nt; }
    sleep 0.3
  done`
  const child = spawn('sudo', ['timeout', '1400', 'bash', '-c', script], { stdio: ['ignore', 'pipe', 'ignore'] })
  child.stdout.on('data', (chunk) => {
    for (const line of String(chunk).trim().split('\n')) {
      say('host:', line)
    }
  })
  return child
}

try {
  const layout = await layOutSecondOrca(template, node)
  const secondKey = await startSecondOrca(layout)
  say(`second Orca answers on its spare port with key ${short(secondKey)}`)
  gate = await openGate(ownerByPort, (owner) => owner.startsWith('sshd'))

  app = await _electron.launch({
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
        say('  desktop:', line.slice(0, 260))
      }
    }
  }
  app.process().stdout.on('data', log)
  app.process().stderr.on('data', log)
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
  const connected = await page.evaluate((id) => window.api.ssh.connect({ targetId: id }), targetId)
  say('connect', connected?.status, connected?.managedServer?.kind)

  let last = 'none'
  const look = async () => {
    const state = await page.evaluate(async () => {
      const [snapshot] = await window.api.runtimeEnvironments.getStatusSnapshots()
      return snapshot
        ? `${snapshot.verification}/${snapshot.blockedReason ?? '-'}/${snapshot.transport}/${snapshot.remoteControl?.lastError ?? '-'}`
        : 'none'
    })
    if (state !== last) {
      last = state
      say('STATUS', state)
    }
    return state
  }
  const usable = (state) => state.startsWith('verified/') && state.includes('/ready/')
  await until('a verified managed server', 240_000, async () => {
    await page.evaluate(async () => {
      const [environment] = await window.api.runtimeEnvironments.list()
      if (environment) {
        await window.api.runtimeEnvironments.getStatus({ selector: environment.id, timeoutMs: 15_000 })
      }
    })
    return usable(await look())
  }, 2000)

  watcher = watchHost()
  const port = await asUser('remote', `grep -o '127.0.0.1:[0-9]*' ${METADATA} | head -1`)
  const pid = await asUser('remote', `grep -o '"pid":[ ]*[0-9]*' ${METADATA} | head -1 | grep -o '[0-9]*'`)
  if (!/^127\.0\.0\.1:\d+$/.test(port) || !/^\d+$/.test(pid) || port.endsWith(':6768')) {
    throw new Error(`the paired server's port or pid is not usable: ${port} ${pid}`)
  }
  const slotFile = await asUser('remote', 'find ~ -name .orcad-readiness -size +0c | head -1')
  const code = await asUser('remote', `grep -o 'orca://pair?code=[^"&]*' ${slotFile} | head -1 | cut -d= -f2-`)
  const pairedKey = JSON.parse(Buffer.from(decodeURIComponent(code), 'base64url').toString('utf8')).publicKeyB64
  say(`paired server ${port} pid ${pid} key ${short(pairedKey)}`)
  if (!pairedKey || pairedKey === secondKey) {
    throw new Error('the two servers do not have two different keys')
  }

  // The server rewrites a missing port file every 10 s; hiding right after a rewrite leaves the most time.
  await asUser('remote', `rm -f ${METADATA}`)
  say('port file removed once, to find the rhythm of its rewrite')
  await until('the server rewrites its port file', 30_000, async () => (await asRoot(`test -s ${METADATA} && echo yes`)) === 'yes', 200)
  const hidden = await asUser('remote', `rm -f ${METADATA}; : > ${slotFile}; test -s ${slotFile} || test -e ${METADATA} || echo hidden`)
  if (hidden !== 'hidden') {
    throw new Error(`the port files are not hidden: ${hidden}`)
  }
  gate.armed = true
  await asRoot('pkill -u remote sshd || true')
  say('PORT FILES HIDDEN, SSH CONNECTION CUT')

  await until('a desktop connection that reached the second Orca through the guessed tunnel', 150_000, async () => {
    await look()
    return gate.answered > 0
  }, 250)
  setUp = true
  say(`TRIGGERED: ${gate.answered} desktop connection(s) got the second Orca's key through the tunnel`)

  if (mode === 'disconnect') {
    await page.evaluate((id) => window.api.ssh.disconnect({ targetId: id }), targetId)
    say('USER DISCONNECTED')
    await sleep(3000)
    const passedBefore = gate.passed
    let sessions = 0
    for (let i = 0; i < 180; i++) {
      sessions += Number(await asRoot('pgrep -u remote sshd | wc -l')) > 0 ? 1 : 0
      await look()
      await sleep(1000)
    }
    const quiet = sessions === 0 && gate.passed === passedBefore && !usable(last)
    say(`VERDICT ${quiet ? 'PASS' : 'FAIL'} ${label}: SSH sessions in ${sessions} of 180 checks after the user's Disconnect, status ${last}`)
  } else {
    const end = Date.now() + 185_000
    while (Date.now() < end) {
      await look()
      await sleep(500)
    }
    const back = usable(await look())
    const alive = await asRoot(`kill -0 ${pid} && echo yes`)
    say(`after 185 s without a user action: ${back ? 'BACK' : 'OFFLINE'}, status ${last}, paired server alive: ${alive}, connections passed to the second Orca: ${gate.passed}`)
    const word = label === 'main' ? (back ? 'NOT REPRODUCED' : 'FAULT SHOWN') : back ? 'PASS' : 'FAIL'
    say(`VERDICT ${word} ${label}`)
    const reply = await page.evaluate(async () => {
      const [environment] = await window.api.runtimeEnvironments.list()
      try {
        const answer = await window.api.runtimeEnvironments.connect({ selector: environment.id, timeoutMs: 45_000 })
        return answer.ok ? 'ok' : `${answer.error?.code}: ${answer.error?.message}`
      } catch (error) {
        return `threw ${error.message}`
      }
    })
    say('USER RECONNECT answered', String(reply).slice(0, 300))
    const stop = Date.now() + 60_000
    while (Date.now() < stop && !usable(await look())) {
      await sleep(500)
    }
    say(`AFTER USER RECONNECT ${label}: ${usable(last) ? 'BACK' : 'STILL OFFLINE'}, status ${last}`)
  }
} catch (error) {
  say(`VERDICT NO RESULT ${label}: ${setUp ? 'stopped after the trigger' : 'setup failed'}:`, String(error?.stack ?? error).slice(0, 900))
  process.exitCode = 2
} finally {
  await Promise.race([app?.close().catch(() => {}), sleep(15_000)])
  watcher?.kill()
  await Promise.race([gate?.close(), sleep(3000)])
  await asRoot('pkill -u remote; pkill -u other; true')
}
process.exit(process.exitCode ?? 0)
