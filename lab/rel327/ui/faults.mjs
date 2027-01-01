/* oxlint-disable eslint/curly, no-await-in-loop, eslint/max-lines, unicorn/prefer-array-find -- throwaway lab driver, never merged */
import { spawn, spawnSync } from 'node:child_process'
import { app, start, bunMode, hx, hostState, policy, sleep, must, log, step, OUT } from './lib.mjs'
import fs from 'node:fs'
import * as ui from './ui.mjs'
import { rowsOf } from './inside.mjs'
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

const HOSTS = '/home/tester/.orca-remote'
const appLog = () => fs.readFileSync(`${OUT}/app-${app.launches}.log`, 'utf8')
const lines = (t) => appLog().split(t).length - 1
const installs = () => lines('installing them again')
const logins = () => spawnSync('docker', ['logs', 'h1'], { encoding: 'utf8', maxBuffer: 1 << 28 }).stderr.split('\n').filter((l) => l.startsWith('Accepted')).length
const received = () => +r.root('cat /sys/class/net/eth0/statistics/rx_bytes')
const fresh = async (n) => {
  const was = logins()
  await ui.disconnect('h1')
  await ui.connect('h1')
  await r.hostBack()
  await sleep(10000)
  n.logins = [was, logins()]
  must(n.logins[1] > was, 'VOID: no new login')
}
/** Deletes the folder and kills the server; lists the folder five times a second from then on. */
const lose = (how = 'whole folder gone') => {
  const n = { pid: r.facts().serverPid, slot: `${HOSTS}/orcad-${r.active()}`, installs: installs(), received: received() }
  r.root(how === 'deleted' ? `rm -f '${n.slot}/orcad-server.js' '${n.slot}/orcad.js'` : `rm -rf '${n.slot}'`)
  must(r.root(`ls '${n.slot}/orcad-server.js' '${n.slot}/orcad.js' '${n.slot}/orcad' 2>&1 | grep -c 'No such'`, { ok: false }) === '3', 'VOID: the files are still there')
  r.root('touch /tmp/look.stop; sleep 1; rm -f /tmp/look.stop /tmp/look.log')
  spawnSync('docker', ['exec', '-d', '-u', 'root', 'h1', 'bash', '-c', `while [ ! -e /tmp/look.stop ]; do echo look; ls -A '${n.slot}' 2>/dev/null; sleep 0.2; done > /tmp/look.log`])
  r.root(`kill -9 ${n.pid}`)
  return n
}
const measure = (n) => {
  n.reinstalls = installs() - n.installs
  n.mb = Math.round((received() - n.received) / 1e4) / 100
  n.names = r.root('grep -vx look /tmp/look.log | sort -u | head -60', { ok: false }).split('\n').filter(Boolean)
  n.looks = +r.root('grep -cx look /tmp/look.log')
  must(!hx('h1', `ls -d /proc/${n.pid} 2>/dev/null`, { ok: false }), 'VOID: the server was not killed')
}
const born = (s) => r.root(`stat -c '%i %W' '${s}' 2>/dev/null`, { ok: false })
const notAgain = async (n, s) => {
  n.born = [born(s)]
  await sleep(180000)
  n.born.push(born(s))
  must(n.born[0] === n.born[1], `the folder was made again: ${n.born}`)
}
const firstLoss = async (n, how, want, label, daemonPid) => {
  Object.assign(n, lose(how))
  await settle(n, [n.pid], 300000, any)
  measure(n)
  must(!n.byHand, 'no server came back by itself')
  await ended(n, [want], label)
  must(n.daemonPid === daemonPid, 'another daemon')
  must(n.reinstalls === 1, `${n.reinstalls} reinstalls`)
  must(n.names.length > 5 && n.mb >= 2 && n.looks > 20, `VOID: measures not proven: ${n.names.length} names, ${n.mb} MB, ${n.looks} looks`)
}
const cardSays = async (name) => {
  await ui.hostsPage()
  const text = (await ui.card('h1').innerText()).replace(/\s+/g, ' ')
  await app.page.screenshot({ path: `${OUT}/card-${name}.png`, timeout: 8000 }).catch(() => {})
  await ui.clear()
  return text
}
const secondLoss = (want) =>
  step(`second loss on one connection (${want})`, async (n) => {
    const { daemonPid } = r.facts()
    await fresh(n)
    const [, login] = n.logins
    n.first = {}
    await firstLoss(n.first, 'whole folder gone', want, 'loss-one', daemonPid)
    must(logins() === login, 'VOID: a new login before the second loss')
    const s = (n.second = lose())
    const wrong = []
    if (want === 'bun') {
      await settle(s, [s.pid], 300000, any)
      if (s.byHand) wrong.push('no server came back by itself')
      await sleep(180000)
    } else {
      s.seen = []
      for (const t = Date.now(); Date.now() - t < 300000; await sleep(2000)) {
        const now = r.facts().server
        if (now !== s.seen.at(-1)?.[1]) s.seen.push([Date.now() - t, now])
      }
    }
    measure(s)
    s.logins = logins()
    s.refused = lines('OrcadProgramMissingError]')
    s.reason = appLog().split('\n').filter((l) => l.includes('cannot run; using the Node server')).at(-1) ?? ''
    s.card = await cardSays(`second-loss-${want}`)
    log('second loss', s)
    must(s.logins === login || s.byHand, 'VOID: a new login during the watch')
    if (s.reinstalls) wrong.push(`${s.reinstalls} reinstalls after the second loss`)
    if (s.names.length) wrong.push(`files appeared: ${s.names}`)
    if (s.mb >= n.first.mb / 2) wrong.push(`${s.mb} MB received after the second loss`)
    if (want === 'bun') {
      if (!/Its program is missing\. It was installed again and went missing again\./.test(s.reason)) wrong.push(`the reason is: ${s.reason}`)
    } else {
      n.back = {}
      // A card in error offers Connect only.
      if (/Disconnect/.test(s.card)) await ui.disconnect('h1')
      n.back.connectMs = await ui.connect('h1', 300000)
      await settle(n.back, [s.pid], 300000, any)
      if (n.back.byHand) wrong.push('one connect by hand did not recover it')
    }
    n.end = {}
    await ended(n.end, ['node'], 'loss-two').catch((e) => wrong.push(e.message))
    if (n.end.daemonPid !== daemonPid) wrong.push('another daemon')
    n.cardAtEnd = await cardSays(`after-${want}`)
    if (want === 'node') await notAgain(n.end, s.slot).catch((e) => wrong.push(e.message))
    must(!wrong.length, wrong.join(' | '))
  })
/** #93883: what the open host card says, read ten times a second (rule-card.txt). */
const MESSAGE = 'files there are missing or can’t be read'
const watchCard = async () => {
  await ui.hostsPage()
  await ui.card('h1').waitFor()
  await app.page.evaluate(() => {
    clearInterval(window.__cardTimer)
    const w = (window.__card = { from: Date.now(), reads: 0, seen: [] })
    window.__cardTimer = setInterval(() => {
      const e = document.querySelector('[data-ssh-target-card][data-ssh-target-label="h1"]')
      const text = e ? e.innerText.replace(/\s+/g, ' ') : 'NO CARD'
      w.reads++
      if (text !== w.seen.at(-1)?.[1]) w.seen.push([Date.now() - w.from, text])
    }, 100)
  })
}
const cardSeen = async () => {
  const w = await app.page.evaluate(() => ({ ...window.__card, ms: Date.now() - window.__card.from }))
  return { ms: w.ms, perSecond: Math.round((w.reads / w.ms) * 10000) / 10, seen: w.seen }
}
const broken = (t) => t.includes(MESSAGE) && /\bError\b/.test(t) && /\bConnect\b(?! to)/.test(t) && !/\bConnected\b/.test(t)
const healthy = (t) => /\bConnected\b/.test(t) && !t.includes(MESSAGE)
const readable = (w) => must(w.perSecond >= 5 && !w.seen.some(([, t]) => t === 'NO CARD'), `VOID: the card was read ${w.perSecond} times a second`)
const net = (on, ...rule) => spawnSync('sudo', ['iptables', on ? '-I' : '-D', 'OUTPUT', '-d', '172.30.0.11', ...rule, '-j', 'DROP'])
const LOSSY = ['-m', 'statistic', '--mode', 'random', '--probability', '0.33']
const servedAgain = async (n, old) => {
  const t = Date.now()
  let good = 0
  while (Date.now() - t < 300000 && good < 5) {
    const s = r.facts()
    good = s.server === 'node' && !old.includes(s.serverPid) && (await r.answers(3000)) ? good + 1 : 0
    await sleep(2000)
  }
  n.servedMs = Date.now() - t
  must(good >= 5, 'no server came back')
}
const brokenSoon = async (n) => {
  const t = Date.now()
  while (Date.now() - t < 60000 && !broken((await cardSeen()).seen.at(-1)?.[1] ?? '')) await sleep(500)
  n.brokenMs = Date.now() - t
  await app.page.screenshot({ path: `${OUT}/card-broken-${Date.now()}.png`, timeout: 8000 }).catch(() => {})
  must(broken((await cardSeen()).seen.at(-1)[1]), `not shown as broken: ${JSON.stringify((await cardSeen()).seen.slice(-2))}`)
}
async function cardCases() {
  const quiet = (name, f, { intact = true } = {}) =>
    step(`card: ${name}`, async (n) => {
      await watchCard()
      await sleep(3000)
      const { serverPid, daemonPid } = r.facts()
      n.logins = [logins()]
      await f(n, serverPid)
      await sleep(15000)
      n.logins.push(logins())
      n.card = await cardSeen()
      readable(n.card)
      must(!n.card.seen.some(([, t]) => t.includes(MESSAGE)), 'the message was shown')
      must(healthy(n.card.seen.at(-1)[1]), `the card ends with ${n.card.seen.at(-1)[1]}`)
      if (!intact) {
        await ui.clear()
        await ended(n, ['node'], `card-${name.replace(/[^a-z]+/gi, '-').slice(0, 20)}`)
        must(n.daemonPid === daemonPid, 'another daemon')
      }
    })
  const gone = (pid) => must(!hx('h1', `ls -d /proc/${pid} 2>/dev/null`, { ok: false }), 'VOID: the server was not killed')
  const cut = (kill) => async (n, pid) => {
    must(net(true).status === 0, 'VOID: the link was not cut')
    if (kill) r.root(`kill -9 ${pid}`)
    await sleep(75000)
    n.lossy = net(true, ...LOSSY).status
    net(false)
    await sleep(60000)
    net(false, ...LOSSY)
    must(n.lossy === 0, 'VOID: no lossy link')
    await servedAgain(n, kill ? [pid] : [])
    if (kill) gone(pid)
    must(logins() > n.logins[0], 'VOID: the link was not lost')
  }
  await quiet('slow reconnect', cut(false))
  await quiet('slow reconnect, server killed', cut(true))
  await quiet('server killed, files intact', async (n, pid) => {
    r.root(`kill -9 ${pid}`)
    await servedAgain(n, [pid])
    gone(pid)
  })
  await quiet('folder cannot be read for two minutes', async (n, pid) => {
    r.root(`stat -c %a '${HOSTS}' > /tmp/mode; chown root:root '${HOSTS}'; chmod 700 '${HOSTS}'; kill -9 ${pid}`)
    must(hx('h1', `ls '${HOSTS}' >/dev/null 2>&1; echo $?`) !== '0', 'VOID: the folder can still be read')
    await sleep(120000)
    r.root(`chown tester:tester '${HOSTS}'; chmod $(cat /tmp/mode) '${HOSTS}'`)
    await servedAgain(n, [pid])
    gone(pid)
  })
  let login
  await step('card: fresh connection and a copy of the folder', async (n) => {
    // The host's ssh server reads the shell once per login, so the one that writes commands down must be set before it.
    r.root('usermod -s /usr/local/bin/logsh tester')
    await fresh(n)
    login = n.logins[1]
    n.slot = `${HOSTS}/orcad-${r.active()}`
    r.root(`mkdir -p /var/lab && rm -rf /var/lab/node && cp -a '${n.slot}' /var/lab/node`)
  }, { fatal: true })
  await quiet('first loss', async (n) => {
    const l = (n.loss = lose())
    await servedAgain(n, [l.pid])
    measure(l)
    must(l.reinstalls === 1, `${l.reinstalls} reinstalls`)
  }, { intact: false })
  let last
  await step('card: second loss', async (n) => {
    must(logins() === login, 'VOID: a new login before the second loss')
    await watchCard()
    await sleep(2000)
    r.root('rm -f /tmp/logsh.log; install -m 666 /dev/null /tmp/logsh.log')
    last = n.loss = lose()
    await brokenSoon(n)
    const at = (await cardSeen()).ms
    await sleep(5000)
    const sent = () => r.root('cat /tmp/logsh.log').split('\n').filter(Boolean).map((x) => x.split('\t'))
    n.triesBefore = sent().length
    n.receivedBefore = received()
    await sleep(120000)
    n.quietMb = +((received() - n.receivedBefore) / 1e6).toFixed(3)
    n.behindTheCard = sent().slice(n.triesBefore)
    must(n.triesBefore > 0, 'VOID: no command was written down')
    measure(n.loss)
    n.card = await cardSeen()
    readable(n.card)
    must(!n.card.seen.some(([ms]) => ms > at), `the card changed: ${JSON.stringify(n.card.seen.slice(-4))}`)
    must(n.loss.reinstalls === 0, `${n.loss.reinstalls} reinstalls`)
    must(logins() === login, 'VOID: a new login')
    must(!n.behindTheCard.length, `${n.behindTheCard.length} commands behind the card`)
  })
  await step('card: one click on Connect', async (n) => {
    must(broken((await cardSeen()).seen.at(-1)[1]), 'VOID: the card is not shown as broken before the click')
    const { daemonPid } = r.facts(), was = installs()
    n.logins = [logins()]
    await watchCard()
    await ui.card('h1').getByRole('button', { name: 'Connect', exact: true }).click()
    await servedAgain(n, [last.pid])
    await sleep(15000)
    n.logins.push(logins())
    n.reinstalls = installs() - was
    n.card = await cardSeen()
    readable(n.card)
    must(healthy(n.card.seen.at(-1)[1]), `the card ends with ${n.card.seen.at(-1)[1]}`)
    must(n.logins[1] - n.logins[0] === 1, `${n.logins[1] - n.logins[0]} new logins`)
    must(n.reinstalls === 1, `${n.reinstalls} reinstalls`)
    await ui.clear()
    await ended(n, ['node'], 'card-clicked')
    must(n.daemonPid === daemonPid, 'another daemon')
  })
  await step('card: put back by someone else', async (n) => {
    await watchCard()
    await sleep(2000)
    const { daemonPid } = r.facts()
    // What another desktop would start again: the same program, arguments, environment, folder and port.
    r.root(`P=${r.facts().serverPid}; rm -rf /tmp/again; mkdir /tmp/again; cp /proc/$P/cmdline /proc/$P/environ /tmp/again/; readlink /proc/$P/cwd > /tmp/again/cwd; readlink /proc/$P/exe > /tmp/again/exe; chown -R tester /tmp/again`)
    n.command = r.root("tr '\\0' ' ' < /tmp/again/cmdline").slice(0, 600)
    n.loss = lose()
    await brokenSoon(n)
    measure(n.loss)
    must(n.loss.reinstalls === 0, `${n.loss.reinstalls} reinstalls`)
    r.root(`rm -rf '${n.loss.slot}'; cp -a /var/lab/node '${n.loss.slot}'`)
    await sleep(20000)
    must(r.facts().server === 'none', 'a server before the other desktop started one')
    hx('h1', 'python3 /usr/local/bin/again.py')
    await servedAgain(n, [n.loss.pid])
    await sleep(15000)
    n.card = await cardSeen()
    readable(n.card)
    must(healthy(n.card.seen.at(-1)[1]), `the card ends with ${n.card.seen.at(-1)[1]}`)
    await ui.clear()
    await ended(n, ['node'], 'card-put-back')
    must(n.daemonPid === daemonPid, 'another daemon')
  })
}
/** rule-lines.txt: does a line come twice after a second loss and a manual reconnect? */
const known = new Set()
const judge = async (n, key) => {
  const f = (n[key] = await r.tickFaults())
  must(f.two.rows >= 500, `VOID: only ${f.two.rows} rows`)
  f.server = r.facts().server
  f.fresh = f.stays.filter((x) => !known.has(x))
  f.fresh.forEach((x) => known.add(x))
  if (f.fresh.length) {
    fs.writeFileSync(`${OUT}/rows-${key}-${Date.now()}.json`, JSON.stringify(await rowsOf(app.page)))
    await app.page.screenshot({ path: `${OUT}/fault-${key}-${Date.now()}.png`, timeout: 8000 }).catch(() => {})
  }
  return f.fresh
}
/** rule-lines-2.txt: the same question with the host's server on Bun. */
async function bunLineRounds(rounds, reset) {
  const onBun = (n, key) => {
    const s = (n[key] = r.facts())
    must(s.server === 'bun', `VOID: ${key}: the server is ${s.server}`)
    r.runningIsPublished((n[`${key}Program`] = {}))
    must(n[`${key}Program`].runningSha === r.SHA, `VOID: ${key}: the running program was not read`)
  }
  const byHand = async (n, key) => {
    const was = logins()
    const b = (n[key] = {})
    b.connectMs = await ui.connect('h1', 420000)
    await settle(b, [], 300000, any)
    must(!b.byHand, `no server after the connect (${key})`)
    must(logins() > was, `VOID: ${key}: no new login`)
  }
  for (let i = 1; i <= rounds; i++)
    await step(`bun line round ${i}`, async (n) => {
      const { daemonPid } = r.facts()
      await reset('bun', n)
      // The counter is young in the first round; the reading needs 500 rows.
      while (+hx('h1', 'cat /tmp/tick', { ok: false }) < 600) await sleep(2000)
      await judge(n, 'afterReset')
      await r.showChat()
      await fresh(n)
      onBun(n, 'beforeLoss')
      n.first = lose()
      await settle(n.first, [n.first.pid], 300000, any)
      measure(n.first)
      must(!n.first.byHand && n.first.reinstalls === 1, `VOID: the first loss: by hand ${n.first.byHand}, ${n.first.reinstalls} reinstalls`)
      onBun(n, 'repaired')
      await judge(n, 'afterRepair')
      await r.showChat()
      await ui.disconnect('h1')
      const away = (n.away = lose())
      await sleep(300000)
      measure(away)
      must(r.facts().server === 'none' && !away.reinstalls && !away.names.length, 'VOID: not without a server for 5 minutes')
      await byHand(n, 'connectOnBun')
      onBun(n, 'connected')
      await judge(n, 'afterReconnectOnBun')
      await r.showChat()
      n.last = lose()
      await settle(n.last, [n.last.pid], 300000, any)
      measure(n.last)
      must(!n.last.byHand && r.facts().server === 'node', `VOID: no move to Node by itself: by hand ${n.last.byHand}, ${r.facts().server}`)
      await judge(n, 'afterMoveToNode')
      await r.showChat()
      await ui.disconnect('h1')
      await byHand(n, 'connectAfterMove')
      await judge(n, 'afterReconnect')
      await r.showChat()
      n.end = r.facts()
      n.daemonWas = daemonPid
      const tick = +hx('h1', 'cat /tmp/tick')
      await sleep(3000)
      must(+hx('h1', 'cat /tmp/tick') > tick && n.afterReconnect.two.last > n.afterReconnect.one.last, 'the counter stopped')
      log(`ROUND ${i}`, Object.fromEntries(Object.entries(n).filter(([, v]) => v?.stays).map(([k, v]) => [k, v.fresh])))
    })
}
async function lineRounds(withLoss, rounds = 10, traffic = true) {
  const back = async (n) => {
    const was = logins()
    n.connectMs = await ui.connect('h1', 300000)
    await settle(n, [], 300000, any)
    must(!n.byHand, 'no server after the connect')
    must(logins() > was, 'VOID: no new login')
  }
  for (let i = 1; i <= rounds; i++)
    await step(`line round ${i}`, async (n) => {
      const { daemonPid } = r.facts()
      if (withLoss) {
        await fresh(n)
        n.first = lose()
        await settle(n.first, [n.first.pid], 300000, any)
        measure(n.first)
        must(!n.first.byHand && n.first.reinstalls === 1, `VOID: the first loss: by hand ${n.first.byHand}, ${n.first.reinstalls} reinstalls`)
        n.auto = await judge(n, 'afterRepair')
        await r.showChat()
        const login = logins()
        const s = (n.second = lose())
        await sleep(300000)
        measure(s)
        s.server = r.facts().server
        must(s.server === 'none' && !s.reinstalls && !s.names.length && logins() === login, `VOID: not without a server for 5 minutes: ${s.server}, ${s.reinstalls} reinstalls`)
        await ui.disconnect('h1')
      } else {
        await judge(n, 'before')
        await r.showChat()
        await ui.disconnect('h1')
        n.awayMs = i % 2 ? 3000 : 300000
        await sleep(n.awayMs)
      }
      await back(n)
      n.manual = await judge(n, 'afterReconnect')
      await r.showChat()
      n.end = r.facts()
      must(n.end.daemonPid === daemonPid, 'another daemon')
      log(`ROUND ${i}`, { auto: n.auto, manual: n.manual })
    })
  if (!traffic) return
  await step('traffic while the files are missing', async (n) => {
    r.root('usermod -s /usr/local/bin/logsh tester')
    await fresh(n)
    if (withLoss) {
      const l = lose()
      await settle(l, [l.pid], 300000, any)
      must(!l.byHand, 'VOID: the first loss was not repaired')
    }
    await sleep(20000)
    r.root('rm -f /tmp/logsh.log; install -m 666 /dev/null /tmp/logsh.log')
    const s = (n.loss = lose())
    await sleep(300000)
    measure(s)
    n.server = r.facts().server
    fs.writeFileSync(`${OUT}/ssh-commands.tsv`, r.root('cat /tmp/logsh.log'))
    n.tries = lines('Could not start the managed Orca server')
    n.card = await cardSays('traffic')
  })
}
const LOOK = `
import hashlib, json, os, re, sys
RUN = re.compile(r'^(orcad\\.log|\\.orcad-(pid|pid-machine|readiness|launch-ssh-session)|\\.install-lock[^/]*|\\.orcad-compile-cache)(/|$)')
def look(top, skip):
    out = {}
    for d, _, files in os.walk(top):
        for f in files:
            p = os.path.join(d, f); name = os.path.relpath(p, top)
            if skip(name): continue
            s = os.lstat(p)
            h = os.readlink(p) if os.path.islink(p) else hashlib.sha256(open(p, 'rb').read()).hexdigest()
            out[name] = [s.st_ino, s.st_mode, s.st_size, h]
    return out
slot, name, old = sys.argv[1:4]
now = {'folder': os.stat(slot).st_ino, 'slot': look(slot, RUN.match), 'runtimes': look(os.path.join(os.path.dirname(slot), 'runtimes'), lambda n: any(x.startswith('.') for x in n.split('/')))}
json.dump(now, open('/tmp/files-' + name, 'w'))
was = json.load(open('/tmp/files-' + old)) if old != name else now
out = {'folder': now['folder'] == was['folder']}
for k in ('slot', 'runtimes'):
    out[k] = {'files': len(was[k]), 'missing': [f for f in was[k] if f not in now[k]][:20], 'changed': [f for f in was[k] if f in now[k] and now[k][f] != was[k][f]][:20], 'new': [f for f in now[k] if f not in was[k]][:20]}
print(json.dumps(out))
`
/** rule-node.txt: what #93699 does on hosts with the Node server. */
const OWN = /^(orcad\.log|\.orcad-(pid|readiness|launch-ssh-session|startup-qualified)|\.install-lock|\.orcad-compile-cache)/
const lookAt = (name, old, s) => {
  spawnSync('docker', ['exec', '-i', '-u', 'root', 'h1', 'bash', '-c', 'cat > /tmp/look.py'], { input: LOOK })
  const l = JSON.parse(r.root(`python3 /tmp/look.py '${s}' ${name} ${old}`))
  for (const k of ['slot', 'runtimes']) for (const x of ['missing', 'changed']) l[k][x] = l[k][x].filter((f) => !OWN.test(f))
  return l
}
const killIt = (n) => {
  n.pid = r.facts().serverPid
  n.slot = `${HOSTS}/orcad-${r.active()}`
  n.installs = installs()
  r.root(`kill -9 ${n.pid}`)
}
const dead = (n) => must(!hx('h1', `ls -d /proc/${n.pid} 2>/dev/null`, { ok: false }), 'VOID: the server was not killed')
const repairedOnce = async (n, label, daemonPid) => {
  await settle(n, [n.pid], 300000, any)
  dead(n)
  // After an app restart the log is a new one, so its count stands alone.
  n.reinstalls = n.appRestarted ? `${installs()} since the app's restart` : installs() - n.installs
  n.state = r.root(`cd '${n.slot}' && ls -la orcad.js orcad-server.js; ls -A | grep -iE 'lock|pid|readi'; ls -A '${HOSTS}' | grep -i lock; echo listening; ss -Hltnp | grep -i node; echo processes; pgrep -af orcad; tail -n 6 orcad.log`, { ok: false }).split('\n')
  must(!n.byHand, 'no server came back by itself')
  must(n.reinstalls === 1, `${n.reinstalls} reinstalls`)
  await ended(n, ['node'], label)
  must(n.daemonPid === daemonPid, 'another daemon')
}
async function nodeCases() {
  // CASE picks one: every case gets a host and an app of its own.
  let k = 0
  const one = (name, f) => (++k === +(process.env.CASE ?? k) ? step(name, f) : undefined)
  const oneFile = (f, how = 'gone') =>
    one(`one file ${how}: ${f}`, async (n) => {
      const { daemonPid } = r.facts()
      await fresh(n)
      const s = `${HOSTS}/orcad-${r.active()}`
      must(r.root(`test -f '${s}/${f}' && echo yes`, { ok: false }) === 'yes', 'VOID: the file was not there')
      r.root(how === 'gone' ? `rm -f '${s}/${f}'` : `chmod 000 '${s}/${f}'`)
      killIt(n)
      must(hx('h1', `test -r '${s}/${f}' || echo gone`, { ok: false }) === 'gone', 'VOID: the file can still be read')
      await repairedOnce(n, `one-file-${how.slice(0, 4)}-${f.replace('.js', '')}`, daemonPid)
    })
  await oneFile('orcad.js')
  await oneFile('orcad-server.js')
  await one('a file gone under a running server', async (n) => {
    await fresh(n)
    const { serverPid, daemonPid } = r.facts(), s = `${HOSTS}/orcad-${r.active()}`, was = installs()
    lookAt('before', 'before', s)
    r.root(`rm -f '${s}/orcad.js'`)
    await sleep(180000)
    n.after = r.facts()
    n.answers = await r.answers()
    n.look = lookAt('after', 'before', s)
    n.reinstalls = installs() - was
    must(n.after.serverPid === serverPid && n.answers, 'the server changed or does not answer')
    must(n.reinstalls === 0, `${n.reinstalls} reinstalls`)
    must(n.look.folder && `${n.look.slot.missing}` === 'orcad.js' && !n.look.slot.changed.length && !n.look.slot.new.filter((f) => !OWN.test(f)).length, `files: ${JSON.stringify(n.look)}`)
    // (b) a process of the user holds a file of the server open and stands in its folder
    hx('h1', `cd '${s}' && (setsid bash -c 'exec 7<orcad-server.js; echo $$ > /tmp/holder; while sleep 1; do :; done' >/dev/null 2>&1 </dev/null &) ; sleep 1`)
    const holder = hx('h1', 'cat /tmp/holder'), read = () => r.root(`sha256sum < /proc/${holder}/fd/7 | cut -c1-64`)
    n.openWas = read()
    n.kill = {}
    killIt(n.kill)
    await repairedOnce(n.kill, 'in-use', daemonPid)
    n.openIs = read()
    must(n.openWas === n.openIs && n.openIs.length === 64, 'the open file changed')
    must(r.root(`ls -d /proc/${holder}/cwd >/dev/null && echo yes`, { ok: false }) === 'yes', 'the process of the user is gone')
    r.root(`kill ${holder}`)
  })
  const P = () => `${HOSTS}/runtimes/node-${r.root(`cat '${HOSTS}/orcad-${r.active()}/.runtime-node'`)}/bin/node`
  const starts = () => appLog().split('Could not start the managed Orca server').length - 1
  const CARD = process.env.PART === 'K'
  const SAYS = { write: 'because Orca can’t write to its folder there. Give your account write access to it.', full: 'because the disk there is full. Free up space on it, then connect again.' }
  const blocked = (name, take, free, proof, file, lost) =>
    one(name, async (n) => {
      const { daemonPid } = r.facts()
      await fresh(n)
      const s = `${HOSTS}/orcad-${r.active()}`
      n.pid = r.facts().serverPid
      const was = installs(), rx = received(), tried = starts()
      if (file || CARD) await watchCard()
      // What the killed server still held is filled up as well.
      const program = P()
      r.root(`${file === 'NOTHING' ? '' : `rm -rf '${lost ?? `${s}${file ? `/${file}` : ''}`}'; `}${take}; kill -9 ${n.pid}${/full/.test(name) ? `; sleep 0.3; cat /dev/zero > '${HOSTS}/ballast2' 2>/dev/null; true` : ''}`)
      n.proof = hx('h1', proof, { ok: false })
      must(n.proof === 'refused', `VOID: still writable: ${n.proof}`)
      n.seen = []
      for (const t = Date.now(); Date.now() - t < (file ? 480000 : 180000); await sleep(2000)) {
        const now = r.facts().server
        if (file && Date.now() - t < 360000) n.startsIn6Min = starts() - tried
        if (now !== n.seen.at(-1)?.[1]) n.seen.push([Date.now() - t, now])
      }
      dead(n)
      n.reinstalls = installs() - was
      n.mb = Math.round((received() - rx) / 1e4) / 100
      n.starts = starts() - tried
      if (file || CARD) n.card = await cardSeen()
      n.warnings = appLog().split('\n').filter((l) => /\[orcad\]|\[ssh\]/.test(l)).slice(-40)
      n.left = r.root(`ls -A '${s}' 2>/dev/null | head; ls -A '${HOSTS}' | head -40`, { ok: false }).split('\n')
      n.proofAtEnd = hx('h1', proof, { ok: false })
      n.lock = r.root(`date; ls -la --time-style=full-iso '${HOSTS}/.orcad-activation-transaction' '${HOSTS}/.orcad-activation-transaction/.install-lock'`, { ok: false }).split('\n')
      n.log = appLog().split('\n').filter((l) => /\[orcad\]/.test(l)).slice(-6)
      n.during = r.facts()
      n.programSha = r.root(`sha256sum < '${program}' 2>/dev/null | cut -c1-64`, { ok: false })
      const tick = +hx('h1', 'cat /tmp/tick')
      await sleep(3000)
      n.ticks = +hx('h1', 'cat /tmp/tick') - tick
      r.root(free)
      must(n.during.server === 'none', `a server ran: ${n.during.server}`)
      if (lost) must(!n.programSha || program.includes(n.programSha), `half a program: ${n.programSha}`)
      must(n.reinstalls <= (file === 'NOTHING' ? 0 : 1), `${n.reinstalls} reinstalls`)
      if (CARD) {
        readable(n.card)
        const last = n.card.seen.at(-1)[1], says = SAYS[/full/.test(name) ? 'full' : 'write']
        must(last.includes(says) && /\bError\b/.test(last), `the card ends with: ${last}`)
        must(!n.card.seen.some(([, t]) => /\.orca-remote|exit \d|Permission denied|ENOENT|No space/.test(t)), 'raw text on the card')
        await sleep(15000)
        n.cardAfterFree = (await cardSeen()).seen.at(-1)[1]
      }
      n.back = {}
      if (/full/.test(name)) {
        n.selfMs = 0
        for (const t = Date.now(); Date.now() - t < (file ? 1500000 : 30000) && r.facts().server === 'none'; await sleep(1000)) n.selfMs = Date.now() - t
        if (file) must(r.facts().server === 'node' && n.selfMs < 120000, `not back by itself within 2 minutes (${n.selfMs} ms, ${r.facts().server})`)
      }
      if (r.facts().server === 'node') {
        // Back already, and nobody pressed anything.
      } else if (CARD && !/full/.test(name)) {
        // Nobody presses anything: the retries bring it back.
        for (const t = Date.now(); Date.now() - t < 120000 && r.facts().server === 'none'; ) await sleep(2000)
        must(r.facts().server === 'node', 'it did not come back by itself')
      } else {
        if (!CARD) await ui.disconnect('h1')
        n.back.connectMs = await ui.connect('h1', 300000)
      }
      await settle(n.back, [n.pid], 300000, any)
      must(!n.back.byHand, 'one connect by hand did not recover it')
      n.end = {}
      await ended(n.end, ['node'], name.replace(/[^a-z]+/gi, '-').slice(0, 20))
      must(n.end.daemonPid === daemonPid, 'another daemon')
      must(n.ticks > 0, 'the counter stopped')
      if (CARD) {
        await watchCard()
        await sleep(20000)
        n.cardAtEnd = (await cardSeen()).seen.at(-1)[1]
        must(healthy(n.cardAtEnd) && !Object.values(SAYS).some((x) => n.cardAtEnd.includes(x)), `the card ends with: ${n.cardAtEnd}`)
      }
    })
  const NOWRITE = [
    `stat -c %a '${HOSTS}' > /tmp/mode; chown root:root '${HOSTS}'; chmod 755 '${HOSTS}'`,
    `chown tester:tester '${HOSTS}'; chmod $(cat /tmp/mode) '${HOSTS}'`,
    `touch '${HOSTS}/probe' 2>/dev/null && echo written || echo refused`
  ]
  const FULL = [
    `df -B1 '${HOSTS}' > /tmp/df; cat /dev/zero > '${HOSTS}/ballast' 2>/dev/null; sync`,
    `rm -f '${HOSTS}/ballast' '${HOSTS}/ballast2' '${HOSTS}/probe'`,
    `echo x > '${HOSTS}/probe' 2>/dev/null && echo written || echo refused`
  ]
  await blocked('no write permission', ...NOWRITE)
  await blocked('full disk', ...FULL)
  await one('a healthy host stays as it is', async (n) => {
    const { daemonPid } = r.facts(), s = `${HOSTS}/orcad-${r.active()}`, was = installs()
    await fresh(n)
    lookAt('well', 'well', s)
    for (let i = 0; i < 3; i++) {
      await fresh({})
      const k = {}
      killIt(k)
      await settle(k, [k.pid], 300000, any)
      dead(k)
      must(!k.byHand, 'no server came back by itself')
    }
    n.look = lookAt('welltoo', 'well', s)
    n.reinstalls = installs() - was
    await ended(n, ['node'], 'healthy')
    must(n.daemonPid === daemonPid, 'another daemon')
    must(n.reinstalls === 0, `${n.reinstalls} reinstalls`)
    must(n.look.slot.files > 30 && n.look.folder && ['slot', 'runtimes'].every((k) => !n.look[k].missing.length && !n.look[k].changed.length), `files: ${JSON.stringify(n.look)}`)
  })
  await oneFile('orcad-boot.js')
  await oneFile('orcad-server.js', 'unreadable')
  await oneFile('daemon-entry.js')
  await blocked('one file gone, no write permission', ...NOWRITE, 'orcad-server.js')
  await blocked('one file gone, full disk', ...FULL, 'orcad-server.js')
  await blocked('nothing gone, full disk', ...FULL, 'NOTHING')
  // Nothing is judged here but that the fault was really made: the records say what main and the PR do.
  const noNode = (name, away, back, proof) =>
    one(name, async (n) => {
      const { daemonPid } = r.facts()
      await fresh(n)
      const s = `${HOSTS}/orcad-${r.active()}`, was = installs(), tried = starts(), sub = (x) => x.replaceAll('SLOT', s)
      const pid = r.facts().serverPid
      await watchCard()
      r.root(`${sub(away)}; kill -9 ${pid}`)
      n.proof = hx('h1', sub(proof), { ok: false })
      must(n.proof === 'broken', `VOID: still usable: ${n.proof}`)
      await sleep(180000)
      n.server = r.facts().server
      n.card = (await cardSeen()).seen.map(([ms, t]) => [ms, t])
      n.reinstalls = installs() - was
      n.starts = starts() - tried
      n.log = appLog().split('\n').filter((l) => /\[orcad\]|\[ssh\]/.test(l)).slice(-12).map((l) => `${l.slice(0, 160)} ... ${l.slice(-400)}`)
      // From the first failed start on. A card with "Error" offers Connect only.
      n.wrong = n.card.filter(([, t], i) => (n.card[i + 1]?.[0] ?? Infinity) > 5000 && /Connected|can’t write|disk there is full|install them again/.test(t)).slice(0, 5)
      if (/Disconnect/.test(n.card.at(-1)[1])) await ui.disconnect('h1')
      else n.errorCard = true
      n.connect = await ui.connect('h1', 60000).catch((e) => `failed: ${e.message.slice(0, 200)}`)
      await sleep(40000)
      n.serverAfterConnect = r.facts().server
      n.reinstallsAfterConnect = installs() - was
      await watchCard()
      await sleep(10000)
      n.cardAfterConnect = (await cardSeen()).seen.at(-1)[1]
      r.root(sub(back))
      for (const t = Date.now(); Date.now() - t < 120000 && r.facts().server === 'none'; await sleep(2000)) n.backMs = Date.now() - t
      n.serverAfterRepair = r.facts().server
      n.sameDaemon = r.facts().daemonPid === daemonPid
      await sleep(20000)
      await watchCard()
      await sleep(10000)
      n.cardAtEnd = (await cardSeen()).seen.at(-1)[1]
      if (CARD) {
        must(n.errorCard && !n.wrong.length, `the card was wrong: ${JSON.stringify(n.wrong)} ${n.card.at(-1)[1]}`)
        must(/\bError\b/.test(n.cardAfterConnect) && !/can’t write|install them again/.test(n.cardAfterConnect), `after Connect: ${n.cardAfterConnect}`)
        must(n.serverAfterRepair === 'node' && n.sameDaemon && healthy(n.cardAtEnd) && !/couldn’t|isn’t/.test(n.cardAtEnd), `at the end: ${n.serverAfterRepair} ${n.cardAtEnd}`)
      }
    })
  await noNode('marker of the Node program unreadable', "chown root:root 'SLOT/.runtime-node'; chmod 600 'SLOT/.runtime-node'", "chown tester:tester 'SLOT/.runtime-node'; chmod 644 'SLOT/.runtime-node'", "test -e 'SLOT/.runtime-node' && ! test -r 'SLOT/.runtime-node' && echo broken")
  const NODE = `'${HOSTS}/runtimes/'node-$(cat 'SLOT/.runtime-node')/bin/node`
  await noNode('shared Node program gone', `mv ${NODE} ${NODE}.away`, `mv ${NODE}.away ${NODE}`, `test -r 'SLOT/.runtime-node' && ! test -e ${NODE} && echo broken`)
  // From here on: rule-node-repair.txt.
  const like = (p) => r.root(`stat -c '%i %Y %a %U %s' '${p}' 2>&1; readlink '${p}'; sha256sum < '${p}' 2>/dev/null; ls -A "$(dirname '${p}')"`, { ok: false })
  const startable = (s) => hx('h1', `M=$(cat '${s}/.runtime-node' 2>/dev/null); [ "\${#M}" = 64 ] && [ -x '${HOSTS}/runtimes/node-'"$M"/bin/node ] && echo usable || echo broken`, { ok: false })
  const begin = async (n) => {
    const { daemonPid } = r.facts(), program = P(), sha = program.match(/node-([0-9a-f]{64})/)[1], s = `${HOSTS}/orcad-${r.active()}`
    must(startable(s) === 'usable' && like(program).includes(sha), 'VOID: not whole before the fault')
    hx('h1', `cp -p '${program}' /tmp/good-node; cp -p '${s}/.runtime-node' /tmp/good-marker`)
    await fresh(n)
    return { daemonPid, program, sha, s, before: like(program) }
  }
  const gone = (name, fault, sameProgram) =>
    one(name, async (n) => {
      const c = await begin(n)
      r.root(fault.replaceAll('SLOT', c.s).replaceAll('NODE', c.program))
      n.proof = startable(c.s)
      must(n.proof === 'broken', 'VOID: still startable')
      killIt(n)
      await repairedOnce(n, name.replace(/[^a-z]+/gi, '-').slice(0, 20), c.daemonPid)
      n.program = [c.before, like(c.program)]
      must(startable(c.s) === 'usable' && n.program[1].includes(c.sha), 'the program is not the pinned one')
      if (sameProgram) must(n.program[0] === n.program[1], 'the program was touched')
    })
  const kept = (name, fault, mend, run = (c) => hx('h1', c)) =>
    one(name, async (n) => {
      const c = await begin(n), was = installs(), tried = starts()
      const put = (x) => x.replaceAll('SLOT', c.s).replaceAll('NODE', c.program)
      run(put(fault))
      n.proof = startable(c.s)
      must(n.proof === 'broken', 'VOID: still startable')
      const all = () => `${like(c.program)}\n${r.root(`stat -c '%i %Y %a %U %s %h' '${c.s}/.runtime-node'; ls -A '${c.s}' | grep '^.stage-'; true`)}`
      n.program = [all()]
      await watchCard()
      const k = {}
      killIt(k)
      await sleep(60000)
      n.startsIn1Min = starts() - tried
      await sleep(120000)
      dead(k)
      n.starts = starts() - tried
      n.server = r.facts().server
      n.card = (await cardSeen()).seen
      n.connect = await ui.connect('h1', 60000).catch((e) => `failed: ${e.message.slice(0, 200)}`)
      await sleep(60000)
      n.startsAfterConnect = starts() - tried - n.starts
      n.serverAfterConnect = r.facts().server
      n.reinstalls = installs() - was
      n.program.push(all())
      n.log = appLog().split('\n').filter((l) => /\[orcad\]|\[ssh\]/.test(l)).slice(-12).map((l) => l.slice(0, 300))
      run(put(mend))
      must(startable(c.s) === 'usable', 'VOID: not put right')
      const t = Date.now()
      n.back = {}
      if (r.facts().server === 'none') await ui.connect('h1', 120000).catch((e) => (n.back.connect = e.message.slice(0, 200)))
      await settle(n.back, [k.pid], 120000, any)
      n.backMs = Date.now() - t
      n.end = {}
      await ended(n.end, ['node'], name.replace(/[^a-z]+/gi, '-').slice(0, 20)).catch((e) => (n.endError = e.message))
      const last = n.card.at(-1)[1], after = n.card.filter((_, i) => (n.card[i + 1]?.[0] ?? Infinity) > 15000).map(([, x]) => x)
      must(n.server === 'none' && n.serverAfterConnect === 'none', `a server ran: ${n.server} ${n.serverAfterConnect}`)
      must(n.reinstalls === 0, `${n.reinstalls} reinstalls`)
      must(n.program[0] === n.program[1], 'the program was touched')
      must(n.starts === 3 && n.startsIn1Min === 3, `${n.startsIn1Min} starts in a minute, ${n.starts} in three`)
      must(n.startsAfterConnect >= 1 && n.startsAfterConnect <= 3, `${n.startsAfterConnect} starts after Connect`)
      must(/\bError\b/.test(last) && /couldn’t confirm/.test(last) && !after.some((x) => /\bConnected\b|can’t write|install them again|\.orca-remote|exit \d/.test(x)), `the card: ${JSON.stringify(after)}`)
      must(!n.back.byHand && !n.endError, `not back after one connect: ${n.endError}`)
      must(n.end.daemonPid === c.daemonPid, 'another daemon')
    })
  await kept('marker of root, not readable', "chown root:root 'SLOT/.runtime-node'; chmod 600 'SLOT/.runtime-node'", "chown tester:tester 'SLOT/.runtime-node'; chmod 644 'SLOT/.runtime-node'", r.root)
  await gone('marker empty', ": > 'SLOT/.runtime-node'", true)
  await gone('marker with other text', "echo made-up > 'SLOT/.runtime-node'", true)
  await gone('marker gone', "rm 'SLOT/.runtime-node'", true)
  await gone('program gone', "rm 'NODE'")
  await gone('program folder gone', `rm -r "$(dirname "$(dirname 'NODE')")"`)
  const OTHER = "echo 'not a program' > 'NODE.x' && chmod MODE 'NODE.x' && mv -f 'NODE.x' 'NODE'", GOOD = "cp -p /tmp/good-node 'NODE.x' && mv -f 'NODE.x' 'NODE'"
  await kept('program not executable', "chmod 644 'NODE'", "chmod 755 'NODE'")
  await kept('program with other content, not executable', OTHER.replace('MODE', '644'), GOOD)
  await kept('program with other content, marker empty', `${OTHER.replace('MODE', '755')}; : > 'SLOT/.runtime-node'`, `${GOOD}; cp /tmp/good-marker 'SLOT/.runtime-node'`)
  await kept('a link to nowhere in the place of the program', "rm 'NODE' && ln -s /nowhere/node 'NODE'", `rm 'NODE'; ${GOOD}`)
  await one('second loss of the program on one connection', async (n) => {
    const c = await begin(n), lost = () => r.root(`rm '${c.program}'`)
    n.first = {}
    lost()
    killIt(n.first)
    await repairedOnce(n.first, 'first-loss', c.daemonPid)
    await watchCard()
    const k = (n.second = {})
    lost()
    killIt(k)
    await sleep(180000)
    dead(k)
    k.reinstalls = installs() - k.installs
    k.server = r.facts().server
    k.card = (await cardSeen()).seen
    must(k.server === 'none' && k.reinstalls === 0, `second loss: ${k.server}, ${k.reinstalls} reinstalls`)
    must(broken(k.card.at(-1)[1]), `the card ends with ${k.card.at(-1)[1]}`)
    k.connectMs = await ui.connect('h1', 300000)
    await settle(k, [k.pid], 300000, any)
    must(!k.byHand && installs() - k.installs === 1, `${installs() - k.installs} reinstalls after Connect`)
    n.end = {}
    await ended(n.end, ['node'], 'second-loss')
    must(n.end.daemonPid === c.daemonPid && like(c.program).includes(c.sha), 'another daemon or program')
  })
  await blocked('program gone, full disk', ...FULL, undefined, `${HOSTS}/runtimes`)
  await blocked('program gone, no write permission', ...NOWRITE, undefined, `${HOSTS}/runtimes`)
  await one('two desktops when the program goes', async (n) => {
    const home = `${process.env.LABHOME}-second`, out = `${OUT}/second`
    fs.mkdirSync(`${home}/run`, { recursive: true, mode: 0o700 })
    fs.mkdirSync(out, { recursive: true })
    for (const f of ['key', 'key.pub']) fs.copyFileSync(`${process.env.LABHOME}/${f}`, `${home}/${f}`)
    const fd = fs.openSync(`${out}/driver.txt`, 'w')
    const other = spawn('node', ['second.mjs'], { env: { ...process.env, LABHOME: home, OUT: out }, stdio: ['ignore', fd, fd] })
    const said = () => fs.readFileSync(`${out}/said.jsonl`, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    try {
      for (const t = Date.now(); !fs.existsSync(`${out}/said.jsonl`) || !said().at(-1).answers; await sleep(1000)) must(Date.now() - t < 300000 && other.exitCode === null, 'VOID: no second desktop')
      const c = await begin(n)
      must(said().at(-1).answers, 'VOID: the second desktop was lost')
      n.otherInstalls = said().at(-1).installs
      r.root(`rm '${c.program}'`)
      killIt(n)
      await settle(n, [n.pid], 300000, any)
      dead(n)
      await sleep(60000)
      n.reinstalls = [installs() - n.installs, said().at(-1).installs - n.otherInstalls]
      n.other = said().slice(-10)
      n.second = said().filter((x, i, a) => x.answers !== a[i - 1]?.answers)
      n.ends = r.facts()
      n.program = like(c.program)
      must(!n.byHand, 'no server came back by itself')
      const [a, b] = n.reinstalls
      must(a <= 1 && b <= 1 && a + b >= 1, `reinstalls: ${a} and ${b}`)
      must(n.other.every((x) => x.answers), 'the second desktop has no server')
      must(n.program.includes(c.sha) && startable(c.s) === 'usable', 'the program is not the pinned one')
      await ended(n, ['node'], 'two-desktops')
      must(n.daemonPid === c.daemonPid, 'another daemon')
    } finally {
      fs.writeFileSync(`${out}/stop`, '')
      for (const t = Date.now(); other.exitCode === null && Date.now() - t < 60000; ) await sleep(500)
      other.kill()
    }
  })
  await one('commands of a healthy start', async (n) => {
    r.root('usermod -s /usr/local/bin/logsh tester')
    await fresh(n)
    for (const set of ['a']) {
      n[set] = []
      // The product stops starting a server that ended three times within ten minutes.
      if (set === 'b') await sleep(660000)
      for (let i = 0; i < 3; i++) {
        r.root('install -m 666 /dev/null /tmp/logsh.full')
        const k = {}
        killIt(k)
        await settle(k, [k.pid], 300000, any)
        dead(k)
        const text = spawnSync('docker', ['exec', '-u', 'root', 'h1', 'cat', '/tmp/logsh.full'], { encoding: 'utf8', maxBuffer: 1 << 28 }).stdout
        must(text.length > 1000 && !k.byHand, 'VOID: no commands written down')
        fs.writeFileSync(`${OUT}/commands-${set}${i}.txt`, text)
        n[set].push(text.split('\n').length - 1)
      }
    }
    r.root('rm /tmp/logsh.full')
  })
  // rule-card-recovered.txt
  await one('silent after a recovery from a full disk', async (n) => {
    const c = await begin(n), file = `${c.s}/orcad-server.js`, login = logins()
    const named = (x) => /disk there is full|can’t write|install them again/.test(x)
    hx('h1', `cp -p '${file}' /tmp/good-server`)
    await watchCard()
    // What the killed server still held is freed only then, so the disk is filled after the kill.
    const pid = r.facts().serverPid
    const fill = `F=$(df -B1 --output=avail '${HOSTS}' | tail -1); [ "$F" -le 3000000 ] || head -c $((F - 3000000)) /dev/zero >> '${HOSTS}/ballast' 2>/dev/null`
    r.root(`${fill}; rm '${file}'; kill -9 ${pid}; for i in 1 2 3 4 5 6; do sleep 0.3; ${fill}; done; true`)
    n.free = r.root(`df -B1 --output=avail '${HOSTS}' | tail -1`).trim()
    for (const t = Date.now(); Date.now() - t < 120000 && !/disk there is full/.test((await cardSeen()).seen.at(-1)[1]); ) await sleep(1000)
    n.full = (await cardSeen()).seen
    n.log = appLog().split('\n').filter((l) => /\[orcad\]|\[ssh\]/.test(l)).slice(-12).map((l) => l.slice(0, 400))
    must(/disk there is full/.test(n.full.at(-1)[1]), `VOID: the disk was not named: ${n.full.at(-1)[1]}`)
    must(/Could not repair the server files/.test(appLog()), 'VOID: no repair was stopped by the disk')
    await app.page.locator('[data-ssh-target-card][data-ssh-target-label="h1"]').getByRole('button', { name: /more|actions|options/i }).first().click({ timeout: 5000 }).catch((e) => (n.menuError = e.message.slice(0, 200)))
    n.menu = await app.page.getByRole('menuitem').allInnerTexts()
    await app.page.keyboard.press('Escape')
    await watchCard()
    r.root(`rm '${HOSTS}/ballast'; cp -p /tmp/good-server '${file}'`)
    n.back = {}
    await servedAgain(n.back, [pid])
    await sleep(20000)
    n.healthy = (await cardSeen()).seen.at(-1)[1]
    must(healthy(n.healthy) && !named(n.healthy), `not healthy before the stop: ${n.healthy}`)
    await watchCard()
    const s = r.facts()
    r.root(`kill -STOP ${s.serverPid}`)
    await sleep(180000)
    n.state = r.root(`awk '{print $3}' /proc/${s.serverPid}/stat`)
    n.silent = (await cardSeen()).seen
    n.answersWhileStopped = await r.answers(3000)
    n.stoppedLog = appLog().split('\n').filter((l) => /live but is not answering/.test(l)).length
    await app.page.screenshot({ path: `${OUT}/card-silent.png`, timeout: 8000 }).catch(() => {})
    r.root(`kill -CONT ${s.serverPid}`)
    n.again = {}
    await servedAgain(n.again, [])
    await sleep(20000)
    n.cardAtEnd = (await cardSeen()).seen.at(-1)[1]
    n.sameServer = r.facts().serverPid === s.serverPid
    n.saysNotConfirmed = n.silent.some(([, x]) => /couldn’t confirm/.test(x))
    must(logins() === login, 'VOID: a new login')
    must(n.state === 'T' && !n.answersWhileStopped && n.stoppedLog > 0, `VOID: not silent and seen: ${n.state} ${n.stoppedLog}`)
    must(!n.silent.some(([, x]) => named(x)), `the card names an old reason: ${n.silent.filter(([, x]) => named(x))[0]}`)
    must(n.sameServer && healthy(n.cardAtEnd) && !/couldn’t|isn’t/.test(n.cardAtEnd), `at the end: ${n.cardAtEnd}`)
    must(n.menu.some((x) => /Details/.test(x)), `no Details: ${n.menu}`)
  })
  await gone('marker of the user, not readable', "chmod 000 'SLOT/.runtime-node'", true)
  // rule-merged-on-main.txt
  await one('the app is killed during the upload of the repair', async (n) => {
    n.host = r.root(`. /etc/os-release; echo "$PRETTY_NAME"; mkdir --version | head -1`)
    const { daemonPid } = r.facts()
    await fresh(n)
    const s = `${HOSTS}/orcad-${r.active()}`, file = `${s}/orcad-server.js`, pid = r.facts().serverPid
    const locks = () => r.root(`find '${HOSTS}' -maxdepth 3 \\( -name '.install-lock*' -o -name '.store-lock*' \\) | sort; pgrep -f '[o]rca-install-lock-holder' || true`, { ok: false })
    const stage = () => +r.root(`du -sbc '${s}'/.stage-* 2>/dev/null | tail -1 | cut -f1`, { ok: false }) || 0
    await sleep(15000)
    n.locks = [locks()]
    const bridge = spawnSync('bash', ['-c', "ip -o -4 addr show | awk '/172\\.30\\.0\\.1\\//{print $2}'"], { encoding: 'utf8' }).stdout.trim()
    const slow = (...x) => spawnSync('sudo', ['tc', 'qdisc', ...x], { encoding: 'utf8' })
    n.slow = slow('add', 'dev', bridge, 'root', 'tbf', 'rate', '8mbit', 'burst', '64kb', 'latency', '400ms')
    must(n.slow.status === 0, `VOID: the link was not slowed: ${n.slow.stderr}`)
    try {
      r.root(`rm '${file}'; kill -9 ${pid}`)
      for (const t = Date.now(); stage() < 2000000; await sleep(200)) must(Date.now() - t < 180000, 'VOID: no upload was seen')
      process.kill(-app.child.pid, 'SIGKILL')
      await sleep(3000)
      n.atKill = { stage: stage(), locks: locks(), installs: installs(), file: r.root(`test -e '${file}' && echo there || echo gone`) }
      n.appLeft = spawnSync('pgrep', ['-af', '^/opt/Orca/orca-ide'], { encoding: 'utf8' }).stdout.trim()
    } finally {
      slow('del', 'dev', bridge, 'root')
    }
    must(n.atKill.file === 'gone' && n.atKill.stage > 0 && n.atKill.installs === 1 && !n.appLeft, `VOID: ${JSON.stringify(n.atKill)} ${n.appLeft.slice(0, 200)}`)
    void app.browser.close().catch(() => {})
    await start()
    const t = Date.now()
    await settle(n, [pid], 300000, any)
    n.backMs = Date.now() - t
    n.reinstalls = installs()
    n.log = appLog().split('\n').filter((l) => /\[orcad\]|\[ssh\]/.test(l)).slice(0, 12).map((l) => l.slice(0, 300))
    await sleep(60000)
    n.locks.push(locks())
    n.stageLeft = stage()
    must(!n.appRestarted && n.backMs < 660000, 'the host did not recover')
    must(n.reinstalls === 1, `${n.reinstalls} reinstalls after opening again`)
    must(n.locks[0] === n.locks[1], `locks: before ${n.locks[0]}, after ${n.locks[1]}`)
    await ended(n, ['node'], 'killed-in-upload')
    must(n.daemonPid === daemonPid, 'another daemon')
  })
}
async function startTimes(times = +(process.env.TIMES ?? 20)) {
  await step('start times', async (n) => {
    n.ms = []
    n.card = []
    for (let i = 0; i < times; i++) {
      await ui.disconnect('h1')
      const k = {}
      killIt(k)
      await sleep(2000)
      must(r.facts().server === 'none', 'VOID: a server runs before the connect')
      const t = Date.now()
      n.card.push(await ui.connect('h1'))
      while (!(await r.answers(1000)) || r.facts().server !== 'node') {
        must(Date.now() - t < 120000, 'no server answers')
        await sleep(50)
      }
      n.ms.push(Date.now() - t)
      dead(k)
      await sleep(3000)
    }
    must(r.facts().server === 'node', 'not on Node')
  })
}
/** The folder of all servers can't be read for a while; nothing is missing, so nothing may be repaired. */
const unreadable = () =>
  step('the folder on the host cannot be read for two minutes', async (n) => {
    const { daemonPid } = r.facts()
    await fresh(n)
    const { serverPid } = r.facts(), s = `${HOSTS}/orcad-${r.active()}`, was = installs()
    spawnSync('docker', ['exec', '-i', '-u', 'root', 'h1', 'bash', '-c', 'cat > /tmp/look.py'], { input: LOOK })
    const look = (name) => JSON.parse(r.root(`python3 /tmp/look.py '${s}' ${name} before`))
    n.before = look('before')
    must(n.before.slot.files > 30 && n.before.runtimes.files > 0, 'VOID: no files to compare')
    r.root(`stat -c %a '${HOSTS}' > /tmp/mode; chown root:root '${HOSTS}'; chmod 700 '${HOSTS}'; kill -9 ${serverPid}`)
    must(hx('h1', `ls '${HOSTS}' >/dev/null 2>&1; echo $?`) !== '0', 'VOID: the folder can still be read')
    await sleep(120000)
    n.during = r.facts().server
    n.inside = look('during')
    n.card = await cardSays('unreadable')
    r.root(`chown tester:tester '${HOSTS}'; chmod $(cat /tmp/mode) '${HOSTS}'`)
    await settle(n, [serverPid], 300000, any)
    must(!hx('h1', `ls -d /proc/${serverPid} 2>/dev/null`, { ok: false }), 'VOID: the server was not killed')
    n.after = look('after')
    n.reinstalls = installs() - was
    n.held = r.record()
    must(n.during === 'none', `VOID: a server ran meanwhile: ${n.during}`)
    must(!n.byHand, 'no server came back by itself')
    await ended(n, ['node'], 'unreadable')
    must(n.daemonPid === daemonPid, 'another daemon')
    must(n.reinstalls === 0, `${n.reinstalls} reinstalls`)
    for (const l of [n.inside, n.after]) for (const k of ['slot', 'runtimes']) for (const x of ['missing', 'changed']) l[k][x] = l[k][x].filter((y) => !OWN.test(y))
    for (const l of [n.inside, n.after]) must(l.folder && [l.slot, l.runtimes].every((x) => !x.missing.length && !x.changed.length), `files differ: ${JSON.stringify(l)}`)
    must(!n.inside.slot.new.length, `new files while unreadable: ${n.inside.slot.new}`)
    must(!n.held?.failed && !n.held?.crashes?.length, `held against Bun: ${JSON.stringify(n.held)}`)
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
  if (!bunMode && part === '3') {
    for (const how of ['deleted', 'whole folder gone'])
      await step(`Node's own server files on the host: ${how}`, async (n) => {
        const { daemonPid } = r.facts()
        await fresh(n)
        await firstLoss(n, how, 'node', `node-${how.replaceAll(' ', '-')}`, daemonPid)
        await notAgain(n, n.slot)
      })
    await unreadable()
    await secondLoss('node')
  }
  if (!bunMode && part === '5') await cardCases()
  if (!bunMode && (part === '6' || part === '7')) await lineRounds(part === '6')
  if (!bunMode && (part === '8' || part === '9')) await lineRounds(part === '8', 0)
  if (!bunMode && /^N\d$/.test(part)) await lineRounds(true, part === 'N0' ? 1 : 11, false)
  if (!bunMode && /^[FGHKLMQ]$/.test(part)) await nodeCases()
  if (!bunMode && part === 'T') await startTimes()
  if (!bunMode) return
  if (/^B\d$/.test(part)) return void (await bunLineRounds(part === 'B0' ? 1 : 9, reset))
  if (part === '4') await secondLoss('bun')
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
      must(n.damaged !== r.SHA || !n.mode.startsWith('-rwx'), 'nothing was damaged')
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
  if (part === '3') { await step('back on Bun', (n) => reset('bun', n)) }
  fs.writeFileSync(`${OUT}/host-record.json`, JSON.stringify(r.record(), null, 1))
  log('faults done')
}
