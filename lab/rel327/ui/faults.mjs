/* oxlint-disable eslint/curly, no-await-in-loop -- throwaway lab driver, never merged */
import { spawnSync } from 'node:child_process'
import { app, bunMode, hx, hostState, policy, sleep, must, log, step, OUT } from './lib.mjs'
import fs from 'node:fs'
import * as ui from './ui.mjs'
import * as r from './rel.mjs'
const strike = (how, max) => {
  r.root('rm -f /tmp/strike.stop /tmp/strike.log')
  spawnSync('docker', ['exec', '-d', '-u', 'root', 'h1', 'python3', '/opt/labnode/strike.py', 'next', how, String(max)])
}
const strikes = (n) => {
  r.root('touch /tmp/strike.stop')
  n.strikes = r.root('cat /tmp/strike.log', { ok: false }).split('\n').slice(0, 20)
  return n.strikes.filter((l) => / (kill|idle) \d+/.test(l)).length
}
const slot = () => r.bunSlot()
/** Changes the program behind the running server's back: a new file in its place, as an interrupted copy or a bad disk leaves it. */
const DAMAGE = {
  deleted: (s) => `rm '${s}/orcad'`,
  'cut short': (s) => `head -c 1000000 '${s}/orcad' > '${s}/x' && chmod 755 '${s}/x' && mv '${s}/x' '${s}/orcad'`,
  'one byte changed': (s) =>
    `cp -p '${s}/orcad' '${s}/x' && python3 -c "import os,sys; f=open(sys.argv[1],'r+b'); at=os.path.getsize(sys.argv[1])*6//10; f.seek(at); b=f.read(1); f.seek(at); f.write(bytes([b[0]^1]))" '${s}/x' && mv '${s}/x' '${s}/orcad'`,
  'not executable': (s) => `chmod 644 '${s}/orcad'`,
  'whole folder gone': (s) => `rm -rf '${s}'`
}
/** Rule for #93699: nobody clicks, and a missing slot is made anew once. */
const byItself = async (n, folder) => {
  n.killed = !hx('h1', `ls -d /proc/${n.pid} 2>/dev/null`, { ok: false })
  must(!n.byHand, 'no server came back by itself')
  if (!folder) return
  const born = () => r.root(`stat -c '%i %W' '${folder}' 2>/dev/null; ls -d '${folder}'* | wc -l`, { ok: false })
  n.folder = [born()]
  await sleep(180000)
  n.folder.push(born())
  must(n.folder[0] === n.folder[1], `the folder was made again: ${n.folder}`)
}
export default async function faults(ctx) {
  const { policies, want } = ctx
  await r.setUp(ctx)
  if (bunMode) {
    await step('keep a good copy of the slot', async (n) => {
      n.slot = slot()
      n.sha = r.slotSha()
      must(n.sha === r.SHA, `the slot holds ${n.sha}`)
      r.root(`mkdir -p /var/lab && cp -a '${n.slot}' /var/lab/slot && echo '${n.slot}' > /var/lab/name`)
    }, { fatal: true })
  }
  /** Not a part of a test: a host as it was before the last fault, serving `target`. */
  const reset = async (target, n) => {
    await r.restartApp(() => {
      if (bunMode) {
        r.clearRecord()
        if (r.slotSha() !== r.SHA || !slot() || r.root('test -x "$(cat /var/lab/name)/orcad" && echo yes', { ok: false }) !== 'yes') r.root('S=$(cat /var/lab/name); rm -rf "$S"; cp -a /var/lab/slot "$S"')
      }
      policy(policies, 9500 + app.launches)
    })
    await r.hostBack(300000)
    for (let i = 0; i < 4 && r.facts().server !== target; i++) {
      await sleep(i ? 30000 : 10000)
      await ui.disconnect('h1')
      await ui.connect('h1')
    }
    n.start = r.facts()
    must(n.start.server === target, `could not prepare: the server is ${n.start.server}`)
  }
  /** The host on its Node server with Bun prepared beside it: the switch comes with the next connect. */
  const prepared = async (n) => {
    await reset('bun', n)
    const off = { killSwitch: true, rolloutPercent: 0 }
    await r.restartApp(() => policy({ 'linux-server-v2': off, 'linux-server-arm64-v2': off }, 9500 + app.launches))
    await r.hostBack()
    if (r.facts().server !== 'node') {
      await ui.disconnect('h1')
      await ui.connect('h1')
    }
    must(r.facts().server === 'node', 'not on Node before the switch')
    await r.restartApp(() => {
      r.clearRecord()
      policy(policies, 9500 + app.launches)
    })
    await r.hostBack()
    if (r.facts().server === 'node') await r.slotReady(n)
    must(r.facts().server === 'node', 'it switched before the test')
  }
  /** Watches what the app does by itself; a person connects by hand only when nothing has come after `ms`. */
  const settle = async (n, old, ms, done) => {
    const t = Date.now()
    n.seen = []
    const watch = async (limit) => {
      let good = 0
      while (Date.now() - t < limit) {
        const s = hostState('h1')
        const now = `${s.server} ${s.serverPid ?? ''}`
        if (now !== n.seen.at(-1)?.[1]) n.seen.push([Date.now() - t, now])
        good = !old.includes(s.serverPid) && done(s) && (await r.answers(3000)) ? good + 1 : 0
        if (good >= 5) return true
        await sleep(2000)
      }
      return false
    }
    if (!(await watch(ms))) {
      n.byHand = true
      await app.page.screenshot({ path: `${OUT}/by-hand-${Date.now()}.png`, timeout: 8000 }).catch(() => {})
      await ui.hostsPage()
      n.card = (await ui.card('h1').innerText()).replace(/\s+/g, ' ')
      await ui.clear()
      await ui.disconnect('h1').catch((e) => (n.disconnect = e.message.slice(0, 200)))
      n.connectMs = await ui.connect('h1', 420000)
      if (!(await watch(ms + 600000))) {
        n.appRestarted = true
        await r.restartApp()
        await ui.disconnect('h1').catch(() => {})
        n.reconnect = await ui.connect('h1', 120000).catch((e) => e.message.slice(0, 150))
        n.afterRestart = await watch(Date.now() - t + 240000)
      }
    }
    n.settledMs = Date.now() - t
    n.record = bunMode ? r.record() : null
    if (n.record) n.record = { crashes: n.record.crashes, failed: n.record.failed, left: n.record.left }
  }
  const ended = (n, ok, label, o) =>
    (async () => {
      const s = r.facts()
      n.endedOn = s.server
      n.slotSha = bunMode ? r.slotSha() : ''
      let bad = ''
      if (!ok.includes(s.server)) bad = `the server is ${s.server}, wanted ${ok}`
      await r.allThere(label, n, o)
      must(!bad, bad)
    })()
  const any = (s) => s.server !== 'none'
  const onNode = (s) => s.server === 'node'

/** The folder of all servers can't be read for a while; nothing is missing, so nothing may be repaired. */
const unreadable = (want) =>
  step('the folder on the host cannot be read for two minutes', async (n) => {
    const { serverPid } = r.facts()
    const all = '/home/tester/.orca-remote', s = `${all}/orcad-${r.active()}`, file = want === 'bun' ? 'orcad' : 'orcad-server.js'
    n.pid = serverPid
    const look = () => r.root(`stat -c '%i %Y %s' '${s}' '${s}/${file}'; ls '${all}' | grep -v -e lock -e tmp | sort | tr '\n' ' '`)
    n.before = look()
    r.root(`stat -c %a '${all}' > /tmp/mode; chown root:root '${all}'; chmod 700 '${all}'; kill -9 ${serverPid}`)
    must(hx('h1', `ls '${all}' >/dev/null 2>&1; echo $?`) !== '0', 'the folder can still be read')
    await sleep(120000)
    n.during = r.facts().server
    n.inside = look()
    r.root(`chown tester:tester '${all}'; chmod $(cat /tmp/mode) '${all}'`)
    await settle(n, [serverPid], 300000, any)
    n.after = look()
    await ended(n, [want], 'unreadable')
    must(n.inside === n.before, 'the folder changed while nobody could read it')
    must(n.after.split('\n').slice(0, 2).join() === n.before.split('\n').slice(0, 2).join(), 'another file serves now')
    if (want === 'bun') must(!n.record?.failed && !n.record?.crashes?.length, `held against Bun: ${JSON.stringify(n.record)}`)
    await byItself(n)
  })
  const part = process.env.PART ?? '1'
  if (part === '1') await step('one crash while idle', async (n) => {
    const { serverPid } = r.facts()
    r.root(`kill -9 ${serverPid}`)
    await settle(n, [serverPid], 180000, any)
    await ended(n, [want], 'crash-idle')
  })
  if (part === '1') await step('one crash in the middle of an answer', async (n) => {
    if (bunMode) await reset('bun', n)
    await r.longAnswer('crash-busy', n)
    const { serverPid } = r.facts()
    r.root(`kill -9 ${serverPid}`)
    await settle(n, [serverPid], 180000, any)
    await sleep(60000)
    n.steps = r.journal()
    await ended(n, [want], 'crash-busy', { cut: true })
  })
  // The answer that the crash cut is judged beside Node's; the later cases count only whole answers.
  r.mine.turns = 0
  if (part === '1') await step('crash after crash', async (n) => {
    if (bunMode) await reset('bun', n)
    const old = []
    for (let i = 0; i < 3; i++) {
      const s = r.facts()
      if (bunMode && s.server === 'node') break
      old.push(s.serverPid)
      r.root(`kill -9 ${s.serverPid}`)
      await settle(n, old, 180000, any)
      n[`round${i}`] = { seen: n.seen, byHand: n.byHand }
    }
    n.kills = old.length
    await ended(n, ['node'], 'crashes')
  })
  if (!bunMode && part === '3') for (const how of ['deleted', 'whole folder gone'])
    await step(`Node's own server files on the host: ${how}`, async (n) => {
      const { serverPid } = r.facts()
      const s = `/home/tester/.orca-remote/orcad-${r.active()}`
      n.files = r.root(`ls -l '${s}'/*.js | head -60`, { ok: false }).split('\n').map((l) => l.split('/').at(-1))
      n.pid = serverPid
      r.root(how === 'deleted' ? `rm -f '${s}/orcad-server.js' '${s}/orcad.js'` : `rm -rf '${s}'`)
      n.gone = r.root(`ls '${s}/orcad-server.js' '${s}/orcad.js' 2>&1 | grep -c 'No such'`, { ok: false })
      must(n.gone === '2', `still there: ${n.gone}`)
      r.root(`kill -9 ${serverPid}`)
      await settle(n, [serverPid], 300000, any)
      await ended(n, ['node'], `node-${how.replaceAll(' ', '-')}`)
      await byItself(n, s)
    })
  if (!bunMode && part === '3') await unreadable('node')
  if (!bunMode) return
  for (const how of part === '1' ? ['idle', 'busy'] : [])
    await step(`hang while serving (${how})`, async (n) => {
      await reset('bun', n)
      // The product leaves a server alone in its first three minutes.
      await sleep(190000)
      const { serverPid } = r.facts()
      n.at = r.root(`python3 /opt/labnode/strike.py now ${serverPid} ${how}`)
      const port = r.root(`ss -Hltnp | grep 'pid=${serverPid},' | awk '{print $4}' | sed 's/.*://' | head -1`)
      hx('h1', `curl -s -m 2 http://127.0.0.1:${port}/ >/dev/null`, { ok: false })
      n.curl = hx('h1', `curl -s -m 6 -o /dev/null http://127.0.0.1:${port}/; echo $?`)
      must(n.curl === '28', `the server still answers: curl ended with ${n.curl}`)
      const ticks = () => +hx('h1', `awk '{print $14+$15}' /proc/${serverPid}/stat`)
      const was = ticks()
      await sleep(3000)
      n.ticksIn3s = ticks() - was
      await settle(n, [serverPid], 600000, onNode)
      await ended(n, ['node'], `hang-${how}`)
    })
  for (const how of part === '2' ? ['kill', 'idle'] : [])
    await step(`at the switch, every new Bun server ${how === 'kill' ? 'crashes' : 'hangs'} at its start`, async (n) => {
      await prepared(n)
      strike(how, 50)
      await sleep(1500)
      const t = Date.now()
      await ui.disconnect('h1')
      n.connectMs = await ui.connect('h1', 900000).catch((e) => `${Date.now() - t}: ${e.message.slice(0, 200)}`)
      await ui.clear()
      await settle(n, [], 420000, onNode)
      n.struck = strikes(n)
      must(n.struck > 0, 'no Bun server was hit')
      await ended(n, ['node'], `start-${how}`)
    })
  for (const how of part === '2' ? ['kill', 'idle'] : [])
    await step(`after a crash, every new Bun server ${how === 'kill' ? 'crashes' : 'hangs'} at its start`, async (n) => {
      await reset('bun', n)
      strike(how, 50)
      await sleep(1500)
      const { serverPid } = r.facts()
      r.root(`kill -9 ${serverPid}`)
      await settle(n, [serverPid], 900000, onNode)
      n.struck = strikes(n)
      must(n.struck > 0, 'no Bun server was hit')
      await ended(n, ['node'], `wake-${how}`)
    })
  for (const [name, f] of part === '3' ? Object.entries(DAMAGE) : [])
    await step(`the server's program on the host: ${name}`, async (n) => {
      await reset('bun', n)
      const { serverPid } = r.facts()
      n.pid = serverPid
      const s = slot()
      r.root(f(s))
      n.damaged = r.slotSha()
      n.mode = hx('h1', `ls -l "$(cat /var/lab/name)/orcad"`, { ok: false })
      must(n.damaged !== r.SHA || !/^-rwx/.test(n.mode), 'nothing was damaged')
      r.root(`kill -9 ${serverPid}`)
      await settle(n, [serverPid], 300000, any)
      // Bun is fine here only when its program is the published one again; allThere reads that from the running process.
      await ended(n, ['node', 'bun'], `damage-${name.replaceAll(' ', '-')}`)
      await byItself(n, s)
    })
  if (part === '3') await step('the prepared program is damaged before the switch', async (n) => {
    await prepared(n)
    r.root(DAMAGE['one byte changed'](slot()))
    n.damaged = r.slotSha()
    must(n.damaged !== r.SHA, 'nothing was damaged')
    await ui.disconnect('h1')
    n.connectMs = await ui.connect('h1', 600000)
    await settle(n, [], 300000, any)
    await ended(n, ['node', 'bun'], 'damaged-before')
  })
  if (part === '3') { await step('back on Bun', (n) => reset('bun', n)); await unreadable('bun') }
  fs.writeFileSync(`${OUT}/host-record.json`, JSON.stringify(r.record(), null, 1))
  log('faults done')
}
