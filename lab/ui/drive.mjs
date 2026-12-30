/* oxlint-disable eslint/curly, eslint/no-unused-vars, eslint/max-lines, eslint/no-useless-escape, unicorn/prefer-array-find -- throwaway lab driver, never merged */
import * as plainMeter from './inside.mjs'
import * as queryMeter from './inside-q.mjs'
const KINDS4 = process.env.KINDS === '4'
const { inApp, inServer, meter, pictures, trace } = KINDS4 ? queryMeter : plainMeter
import fs from 'node:fs'
import {
  MODE,
  FLOOD,
  bunMode,
  daemonMode,
  OUT,
  HOME,
  UD,
  VERSION,
  log,
  step,
  start,
  quit,
  app,
  api,
  rpc,
  until,
  must,
  sleep,
  hx,
  hostUp,
  sshWorks,
  drop,
  hostState,
  slots,
  policy,
  newApp,
  RELEASE,
  downloads,
  serveRelease,
  sudo,
  shot,
  results,
  skip
} from './lib.mjs'
import * as ui from './ui.mjs'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
const ON = { killSwitch: false, rolloutPercent: 0 }
const policies = {
  ...(bunMode ? { 'linux-server': ON, 'linux-server-v2': ON } : {}),
  ...(daemonMode ? { 'linux-server-daemon': ON } : {})
}
const want = bunMode ? 'bun' : 'node',
  wantDaemon = daemonMode ? 'bun' : 'node'
const p = () => app.page
const brief = (s) => ({
  server: s.server,
  serverMb: s.serverMb,
  daemon: s.daemon,
  daemonMb: s.daemonMb
})
const release = await serveRelease()
// PHASE: 'setup' lets the server's own app prepare the host; 'test' is another desktop that finds that server running.
const PHASE = process.env.PHASE
if (PHASE !== 'test') {
  hostUp('h1')
  hostUp('h2')
}
await until('ssh', () => sshWorks('h1') && sshWorks('h2'), 30000)
const USERENV = MODE.includes('userenv')
const CACHE_VAR = 'BUN_RUNTIME_TRANSPILER_CACHE_PATH'
const USER_VALUE = '/home/tester/my-own-bun-cache'
if (USERENV) {
  hx('h1', `echo ${CACHE_VAR}=${USER_VALUE} >> /etc/environment`, { user: 'root' })
  hx('h1', 'mkdir -p ~/.bun/bin && echo made-up > ~/.bun/bin/keep')
}
const OLD = Boolean(process.env.OLDAPP)
policy(OLD ? {} : policies)
fs.writeFileSync(
  `${UD}/orca-data.json`,
  JSON.stringify({
    settings: {
      uiLanguage: 'en',
      defaultTuiAgent: 'blank',
      terminalGpuAcceleration: 'off',
      sidebarSectionsIntro: 'dismissed',
      nativeChatProviders: { claude: true },
      telemetry: {
        optedIn: false,
        installId: '00000000-0000-4000-8000-000000000000',
        existedBeforeTelemetryRelease: false
      }
    },
    onboarding: { flowVersion: 4, closedAt: 1, outcome: 'completed', lastCompletedStep: 5 },
    ui: {
      contextualToursAutoEligible: false,
      contextualToursSeenIds: [
        'workspace-board',
        'browser',
        'browser-extensions',
        'tasks',
        'automations',
        'workspace-creation'
      ],
      browserImportHintHidden: true,
      worktreeCardsIntroNoticeSeen: true
    },
    repos: []
  })
)

let shell1, keepFile
await step(
  'app starts',
  async (n) => {
    await start()
    await sleep(4000)
    n.version = await api('window.api.updater?.getVersion?.() ?? null').catch(() => null)
    n.errors = await p()
      .getByText(/something went wrong/i)
      .count()
    must(n.errors === 0, 'error page')
  },
  { fatal: true }
)
await step('turn on Chat UI from its card', async (n) => {
  const b = p().getByRole('button', { name: 'Use Chat UI' })
  await b.waitFor({ timeout: 8000 })
  await b.click()
  await b.waitFor({ state: 'hidden' })
  n.surface = JSON.stringify(await api('window.api.settings.get()')).match(
    /"[^"]*[sS]urface[^"]*":[^,]*/g
  )
})
await step(
  'settings: opt in to Bun with the real switch',
  async (n) => {
    await ui.openSettings(/Experimental/)
    const sw = p().getByRole('switch', { name: 'Toggle Bun AOT runtime' })
    await sw.evaluate((e) => e.scrollIntoView({ block: 'center' }))
    await sleep(500)
    n.before = await sw.getAttribute('aria-checked')
    // Cards such as "Update Available" can lie over the switch; a user closes them.
    for (let i = 0; i < 5; i++) {
      await ui.cards()
      if (await sw.click({ timeout: 3000 }).then(() => true, () => false)) break
      must(i < 4, 'the switch stays covered')
    }
    await until(
      'saved',
      async () => (await api('window.api.settings.get()')).experimentalBunAotRuntime === true
    )
    n.status = (await api('window.api.app.bunAotRuntime.getStatus()')).state
    await p().getByRole('button', { name: 'Restart later' }).click()
    await ui.clear()
    await quit()
    await start()
    await sleep(3000)
    must(
      (await api('window.api.settings.get()')).experimentalBunAotRuntime === true,
      'lost after restart'
    )
  },
  { fatal: true }
)
await step(
  'add the SSH host',
  async () => {
    await ui.addHost('h1')
  },
  { fatal: true }
)
/** Read from the running server's own folder and from the running app. */
const proof = (name) =>
  step(
    name,
    async (n) => {
      const pair = JSON.parse(process.env.PAIR)
      n.app = await api('window.api.updater.getVersion()')
      const s = hostState('h1')
      const run = s.procs.find((x) => x.pid === s.serverPid)
      n.pid = s.serverPid
      n.slot = `${run.exe} ${run.cmd}`.match(/\.orca-remote\/(orcad-[^/ ]+)/)[1]
      n.sha = hx('h1', `sha256sum < ~/.orca-remote/${n.slot}/${pair.file}`).slice(0, 64)
      n.fixed = +hx('h1', `grep -rlaF ackRecoveryImageOutdated ~/.orca-remote/${n.slot} | wc -l`)
      n.pair = pair
      must(n.app === pair.appVersion, `the app is ${n.app}`)
      must(n.sha === pair.sha, `the server is ${n.sha}`)
      must(n.fixed > 0 === pair.fixed, `the freeze fix is in ${n.fixed} files`)
    },
    { fatal: true }
  )
async function endSetup() {
  await step(
    'leave the server to another desktop',
    async (n) => {
      n.host = brief(hostState('h1'))
      must(n.host.server === want && n.host.daemon === wantDaemon, JSON.stringify(n.host))
      await quit()
      // An app replaces a server unless a newer Orca set it up; this is the product's own rule for such a pair.
      n.record = hx(
        'h1',
        `python3 - <<'EOF'
import glob, json, os
f, = [x for x in glob.glob(os.path.expanduser('~/.orca-remote/*')) if os.path.isfile(x) and '"activeAppVersion"' in open(x, errors='replace').read(100000)]
r = json.load(open(f))
was = r['activeAppVersion']
r['activeAppVersion'] = '1.99.0'
with open(f, 'r+') as o:
    o.write(json.dumps(r)); o.truncate()
print(os.path.basename(f), was, r['active'])
EOF`
      )
    },
    { fatal: true }
  )
  process.exit(0)
}
if (PHASE === 'test') {
  await step(
    'connect to the server that runs there',
    async (n) => {
      n.connectMs = await ui.connect('h1')
      Object.assign(n, brief(hostState('h1')))
      must(ui.id('h1'), 'no environment')
      n.listed = await until('the project', () => ui.row('main').isVisible(), 15000).catch(() => false)
      if (!n.listed) await ui.addProject('h1', '/home/tester/demo', 'git')
      await ui.clear()
    },
    { fatal: true }
  )
  skip.on = true
}
await step(
  'first connect installs the Node server',
  async (n) => {
    n.connectMs = await ui.connect('h1')
    const s = hostState('h1')
    Object.assign(n, brief(s))
    must(s.server === 'node', `server is ${s.server}`)
    must(ui.id('h1'), 'no environment')
  },
  { fatal: true }
)
await step(
  'open the git project',
  async () => {
    await ui.addProject('h1', '/home/tester/demo', 'git')
    await ui.clear()
    log(await ui.rows().allInnerTexts())
  },
  { fatal: true }
)
await step('open the plain folder', async () => {
  await ui.addProject('h1', '/home/tester/plain', 'folder')
  await ui.clear()
  log(await ui.rows().allInnerTexts())
})

const row = (name) => ui.openWorkspace(name)
const G = 'main',
  term = {}
await step(
  'terminal in the project: first command',
  async (n) => {
    await row(G)
    await ui.term().waitFor({ timeout: 30000 })
    await sleep(3000)
    n.tabs = await ui.tabs().count()
    await ui.type('export KEEP=kept1')
    term.a = await ui.run('h1', 'uname -s')
    n.shell = term.a
    must(/^\d+:kept1:\/dev\/pts/.test(term.a), term.a)
  },
  { fatal: true }
)
await step('a second terminal with a running counter', async (n) => {
  await ui.newTerminal()
  await ui.type('for i in $(seq 1 100000); do echo tick-$i; echo $i > /tmp/tick; sleep 1; done')
  await ui.see(/tick-3/)
  n.tabs = await ui.tabs().count()
})
const HOST_ROOT = '/home/tester/orca/made-up-root'
const hostRoot = async () => (await rpc(ui.id('h1'), 'settings.get')).settings.workspaceDir
await step('a setting kept on the host: workspace folder', async (n) => {
  n.was = await hostRoot()
  await rpc(ui.id('h1'), 'settings.update', { workspaceDir: HOST_ROOT })
  n.now = await hostRoot()
  must(n.now === HOST_ROOT, `it is ${n.now}`)
})
if (OLD) {
  await step(
    'update the app from 1.4.323 to 1.4.324 with live terminals on its Node server',
    async (n) => {
      n.old = { ...brief(hostState('h1')), slots: slots('h1') }
      const tick = +hx('h1', 'until t=$(cat /tmp/tick) && [ -n "$t" ]; do sleep 0.05; done; echo $t')
      await quit()
      newApp()
      policy(policies, 9100)
      await start()
      await sleep(5000)
      n.version = await api('window.api.updater?.getVersion?.() ?? null').catch(() => null)
      must(n.version === '1.4.324', `the app is ${n.version}`)
      await row(G)
      await ui.term().waitFor({ timeout: 60000 })
      await sleep(3000)
      n.now = { ...brief(hostState('h1')), slots: slots('h1') }
      n.ticks = +hx('h1', 'until t=$(cat /tmp/tick) && [ -n "$t" ]; do sleep 0.05; done; echo $t') - tick
      must(n.ticks > 0, 'the counter stopped')
      await ui.tabs().first().click()
      n.shell = await ui.run('h1', 'true')
      must(n.shell === term.a, 'another shell')
    },
    { fatal: true }
  )
}
if (PHASE === 'setup' && !bunMode) await endSetup()
await step('open a file and leave an unsaved edit', async () => {
  await openFile('rows.txt')
  await p().locator('.monaco-editor:visible .view-lines').first().click()
  await p().keyboard.press('Control+Home')
  await p().keyboard.type('UNSAVED ')
  must(!hx('h1', 'head -1 ~/demo/rows.txt').includes('UNSAVED'), 'saved by itself')
})
async function openFile(name, folder) {
  await p().keyboard.press('Control+Shift+E')
  const r = (t) => p().locator('[data-file-explorer-row]:visible').filter({ hasText: t }).first()
  await r(folder ?? name).waitFor()
  if (folder && !(await r(name).isVisible())) {
    await r(folder).click()
  }
  await r(name).click()
  await p()
    .locator('.monaco-editor:visible .view-lines, .rich-markdown-editor:visible')
    .first()
    .waitFor()
}

await step(
  'wait until the host is ready for the switch',
  async (n) => {
    if (!bunMode) {
      await sleep(60000)
      n.slots = slots('h1')
      must(!/ bun/.test(n.slots), 'a Bun server on a host that should have none')
      return
    }
    const t = Date.now()
    await until('the Bun slot beside the Node one', () => / bun/.test(slots('h1')), 300000, 2000)
    await sleep(8000)
    n.readyMs = Date.now() - t
    n.slots = slots('h1')
    n.downloads = downloads.length
    if (RELEASE) {
      n.sha = hx('h1', 'sha256sum ~/.orca-remote/orcad-*/orcad')
      must(n.sha.includes(process.env.SERVER_SHA), 'not the published server program')
    }
    n.still = hostState('h1').server
    must(n.still === 'node', 'it switched without a reconnect')
  },
  { fatal: true }
)
if (process.env.STARTS) {
  await step('start-up checks of both servers in turns', async (n) => {
    const before = hostState('h1')
    must(before.server === 'node' && before.daemon === 'node', JSON.stringify(brief(before)))
    execFileSync('docker', ['exec', 'h1', 'mkdir', '-p', '/var/lab'])
    for (const f of ['old.tar', 'new.tar', 'starts.py'])
      execFileSync('docker', ['cp', f === 'starts.py' ? f : `${process.env.TARS}/${f}`, `h1:/var/lab/${f}`])
    execFileSync('docker', ['exec', 'h1', 'chmod', '-R', 'a+rX', '/var/lab'])
    const fd = fs.openSync(`${OUT}/starts.jsonl`, 'w')
    const r = spawnSync('docker', ['exec', '-u', 'tester', 'h1', 'python3', '/var/lab/starts.py', process.env.STARTS, String((process.env.PART % 2) ^ 1)], { stdio: ['ignore', fd, 'inherit'] })
    n.lines = fs.readFileSync(`${OUT}/starts.jsonl`, 'utf8').trim().split('\n').length
    const after = hostState('h1')
    n.sameServer = before.serverPid === after.serverPid
    must(r.status === 0 && n.lines === +process.env.STARTS, `ended with ${r.status}, ${n.lines} cycles`)
    must(n.sameServer, 'the old server was replaced meanwhile')
  })
  await quit()
  process.exit(0)
}
if (MODE.endsWith('-chat')) {
  const chat = () => p().locator('[data-native-chat-root="true"]:visible').first()
  const say = async (t) => {
    await chat().locator('[data-native-chat-prompt-editor="true"]').first().click()
    await p().keyboard.type(t)
    await chat().getByRole('button', { name: 'Send', exact: true }).click()
  }
  const agents = () =>
    hx('h1', 'pgrep -f "[c]laude-stub.*input-format" | tr "\\n" " "', { ok: false })
  const look = async () => {
    const t = await chat().innerText()
    const steps = [...t.matchAll(/Step (\d+):/g)].map((m) => +m[1])
    return {
      working: await chat().getAttribute('data-native-chat-working'),
      agents: agents(),
      steps: steps.length,
      last: steps.at(-1),
      twice: steps.length - new Set(steps).size,
      replies: (t.match(/Stub reply\./g) ?? []).length,
      end: t.replace(/\s+/g, ' ').slice(-260)
    }
  }
  const toggle = async () => {
    await ui.openSettings(/Experimental/)
    const sw = p().getByRole('switch', { name: 'Toggle Bun AOT runtime' })
    await sw.evaluate((e) => e.scrollIntoView({ block: 'center' }))
    await sleep(500)
    await sw.click()
    await until(
      'saved',
      async () => (await api('window.api.settings.get()')).experimentalBunAotRuntimeOptOut === true
    )
    await ui.clear()
  }
  await step(
    'chat: first answer before the switch',
    async () => {
      await row(G)
      await p()
        .getByRole('button', { name: 'New tab', exact: true })
        .locator('visible=true')
        .first()
        .click()
      await p()
        .getByRole('menuitem', { name: /^Claude(?:\s|$)/i })
        .first()
        .click()
      await chat().waitFor({ timeout: 60000 })
      await say('hello there')
      await chat().getByText('Stub reply.').first().waitFor({ timeout: 60000 })
    },
    { fatal: true }
  )
  const perRow = () =>
    hx(
      'h1',
      `python3 - <<'EOF'
import glob, os, re, sqlite3
for f in glob.glob(os.path.expanduser('~/.*/**/agent-session-domain.db'), recursive=True):
    c = sqlite3.connect(f)
    c.row_factory = sqlite3.Row
    for r in c.execute('select * from journal_items order by ordinal'):
        cols = []
        for k in r.keys():
            s = [int(x) for x in re.findall(r'Step (\\d+): checking', str(r[k]))]
            if s: cols.append('%s %d..%d n=%d different=%d' % (k, min(s), max(s), len(s), len(set(s))))
        if cols: print(r['ordinal'], r['item_id'][-12:], r['kind'], r['message_role'], 'rev', r['revision'], '|', '; '.join(cols))
EOF`,
      { ok: false }
    )
  await step('chat: a whole answer with no switch (control)', async (n) => {
    await say('count-up with no switch')
    await sleep(75000)
    n.look = await look()
    must(n.look.last === 299, `last step ${n.look.last}`)
    n.rows = perRow()
  })
  for (const [name, target] of [
    ['to the new server', want],
    ['back to Node', 'node']
  ]) {
    await step(`chat mid-answer during the switch ${name}`, async (n) => {
      if (name === 'back to Node' && bunMode) await toggle()
      await row(G)
      await say(`count-up ${name}`)
      const since = async (mark) => (await chat().innerText()).split(mark)[1] ?? ''
      await until(
        'a streaming answer',
        async () => /Step 9:/.test(await since(`count-up ${name}`)),
        30000
      )
      n.before = { ...(await look()), textSincePrompt: (await since(`count-up ${name}`)).length }
      const pid = hostState('h1').serverPid
      const t = Date.now()
      await ui.disconnect('h1')
      // Node has nothing to switch to, so a plain server restart is its comparison.
      if (!bunMode) hx('h1', `kill -TERM ${pid}`)
      n.connectMs = await ui.connect('h1')
      const s = hostState('h1')
      Object.assign(n, brief(s))
      n.newServer = s.serverPid !== pid
      await row(G)
      await chat()
        .waitFor({ timeout: 30000 })
        .catch(() => {})
      n.awayMs = Date.now() - t
      n.seen = []
      for (let i = 0; i < 10; i++) {
        n.seen.push(await look().catch((e) => e.message.slice(0, 120)))
        await sleep(8000)
      }
      await shot(`chat-${target}`)
      n.wrote = hx('h1', 'tail -n 3 ~/stub.jsonl.count', { ok: false })
      must(s.server === target && n.newServer, `server is ${s.server}, new: ${n.newServer}`)
      const now = await look()
      must(now.twice === 0, 'steps drawn twice')
      must(now.working !== 'true', 'it still says it is working')
      await say(`still there after ${name}`)
      await until(
        'an answer afterwards',
        async () => /Stub reply\./.test(await since(`still there after ${name}`)),
        60000
      )
      await sleep(3000)
      n.journal = hx(
        'h1',
        `python3 - <<'EOF'
import glob, os, re, sqlite3
for f in glob.glob(os.path.expanduser('~/.*/**/agent-session-domain.db'), recursive=True):
    c = sqlite3.connect(f)
    text = ' '.join(str(r) for r in c.execute('select payload_json from journal_items'))
    seen = [int(x) for x in re.findall(r'Step (\\d+): checking', text)]
    want = [i for i in range(1, 300) if i % 25]
    print('steps', len(seen), 'different', len(set(seen)), 'missing', [i for i in want if i not in seen][:10], 'per turn', min(seen.count(i) for i in want), max(seen.count(i) for i in want))
EOF`,
        { ok: false }
      )
      n.rows = perRow()
      const turns = name === 'back to Node' ? 3 : 2
      must(n.journal.includes(`missing [] per turn ${turns} ${turns}`), n.journal)
      n.after = await look()
      n.requests = hx('h1', 'cut -c1-200 ~/stub.jsonl | tail -n 6', { ok: false })
    })
  }
  await quit()
  process.exit(0)
}
/** Disconnects, connects, and times inside the page until the editor shows the unsaved text. Clicks the file tab at once. */
async function switchWithEdit(text, tab, marks = false) {
  await row(G)
  await ui.tabs().nth(tab).click()
  await ui.term().waitFor()
  await ui.disconnect('h1')
  await p().evaluate((text) => {
    const w = (window.editorWatch = { connect: 0, tab: 0, shown: 0 })
    const click = (e) => {
      if (e.target.closest('button')?.innerText.trim() === 'Connect') w.connect = performance.now()
      if (e.target.closest('[data-active]')?.innerText.includes('rows.txt'))
        w.tab = performance.now()
    }
    addEventListener('pointerdown', click, true)
    const look = () => {
      const lines = [...document.querySelectorAll('.monaco-editor .view-lines')]
      if (w.tab && lines.some((l) => l.textContent.includes(text) && l.checkVisibility())) {
        w.shown = performance.now()
        removeEventListener('pointerdown', click, true)
      } else if (window.editorWatch === w) requestAnimationFrame(look)
    }
    look()
  }, text)
  if (marks) {
    await p().evaluate(() => {
      window.pageMarks = []
      let last = ''
      setInterval(() => {
        const c = document.querySelector('[data-ssh-target-card]')
        const now = c ? c.innerText.replace(/\s+/g, ' ') : ''
        if (now !== last) pageMarks.push([Date.now(), (last = now)])
      }, 30)
      addEventListener(
        'pointerdown',
        (e) => pageMarks.push([Date.now(), `click ${e.target.innerText?.slice(0, 30)}`]),
        true
      )
    })
  }
  const connectMs = await ui.connect('h1')
  await row(G)
  await ui.fileTab('rows.txt').click()
  const lines = p().locator('.monaco-editor:visible .view-lines').first()
  const atOnce = (await lines.innerText({ timeout: 15000 }).catch(() => '')).includes(text)
  const w = await until(
    'shown',
    () => p().evaluate(() => editorWatch.shown && editorWatch),
    15000
  ).catch(() => null)
  const onDisk = hx('h1', 'head -1 ~/demo/rows.txt').includes(text)
  if (!w) await shot(`edit-lost-${text}`)
  const watch = w ?? (await p().evaluate(() => editorWatch))
  must(watch.connect > 0 && watch.tab > watch.connect, 'a click was not timed')
  return {
    text,
    connectMs,
    atOnce,
    onDisk,
    lost: !w,
    fromConnect: w && Math.round(w.shown - w.connect),
    fromTab: w && Math.round((w.shown - w.tab) * 10) / 10
  }
}
/** Another request to the host while it is being switched: sent the given time after the new server's process starts ("open": when its port opens). */
function pokeDuringSwitch(n, when) {
  n.poke = { when }
  const tail = spawn('docker', ['exec', 'h1', 'tail', '-n', '+1', '-F', '/tmp/record.txt'])
  let text = ''
  tail.stdout.on('data', async (d) => {
    text += d
    const hit =
      when === 'open'
        ? /PORT closed[^]*PORT open/.test(text)
        : /START \d+ \S*\/orcad --json --bind/.test(text)
    if (n.poke.sent || !hit) return
    n.poke.sent = Date.now()
    tail.kill()
    if (when !== 'open') await sleep(+when)
    n.poke.asked = Date.now()
    await rpc(ui.id('h1'), 'status.get', {}, 20000).then(
      () => (n.poke.got = 'answer'),
      (e) => (n.poke.got = e.message.slice(0, 200))
    )
    n.poke.done = Date.now()
  })
}
/** The check that waits for the update's lock hangs in one host command until the update has finished: a slow host, the same for both builds. */
function holdOldCheck(after) {
  const root = (...a) => spawnSync('docker', ['exec', '-u', 'root', 'h1', ...a])
  spawnSync('docker', ['cp', 'mkdir-held.sh', 'h1:/tmp/mkdir-held.sh'])
  const r = root(
    'sh',
    '-c',
    `rm -f /tmp/closed /tmp/held.txt; echo ${after} > /tmp/hold-after; [ -e /usr/bin/mkdir.real ] || cp /usr/bin/mkdir /usr/bin/mkdir.real; install -m 755 /tmp/mkdir-held.sh /usr/bin/mkdir`
  )
  must(r.status === 0, `the slow command was not set up: ${r.stderr}`)
}
/** Many requests to the host, as windows and phones send them when a host comes back: every 50 ms from the new server's port opening, for 3 s. */
function burstDuringSwitch(n) {
  n.burst = { asked: 0, answered: 0, failed: 0 }
  const tail = spawn('docker', ['exec', 'h1', 'tail', '-n', '+1', '-F', '/tmp/record.txt'])
  let text = ''
  tail.stdout.on('data', async (d) => {
    text += d
    if (n.burst.first || !/PORT closed[^]*PORT open/.test(text)) return
    n.burst.first = Date.now()
    tail.kill()
    while (Date.now() - n.burst.first < 3000) {
      n.burst.asked++
      rpc(ui.id('h1'), 'status.get', {}, 10000).then(
        () => n.burst.answered++,
        () => n.burst.failed++
      )
      await sleep(50)
    }
  })
}
/** The new server stops dead the moment it is the active one. The app must say so, not trust an earlier check, and recover later. */
async function stuckSwitch(n) {
  spawnSync('docker', ['cp', 'freeze.py', 'h1:/tmp/freeze.py'])
  spawnSync('docker', ['exec', '-d', '-u', 'root', 'h1', 'python3', '/tmp/freeze.py'])
  await ui.disconnect('h1')
  await ui.hostsPage()
  const card = () => ui.card('h1').innerText()
  const t = Date.now()
  n.seen = []
  await ui.card('h1').hover()
  await ui.card('h1').getByRole('button', { name: 'Connect', exact: true }).click()
  for (let last = ''; Date.now() - t < 60000; await sleep(100)) {
    const now = (await card()).replace(/\s+/g, ' ')
    if (now !== last) n.seen.push([Date.now() - t, (last = now)])
  }
  await shot('while-stuck')
  n.held = hx('h1', 'cat /tmp/held.txt', { ok: false })
  n.frozen = hx('h1', 'cat /tmp/frozen.txt')
  const pid = n.frozen.split(' ')[1]
  n.state = hx('h1', `grep State /proc/${pid}/status`)
  must(/T/.test(n.state), 'the server was not stopped')
  n.said = (
    fs.readFileSync(`${OUT}/marks-app.txt`, 'utf8').match(/^.*not answering:.*$/gm) ?? []
  ).map((l) => `${Math.round(+l.split(' ')[0] * 1000) - t} ${l.slice(-90)}`)
  // After the messages are read: this request makes the app check again.
  n.whileFrozen = await rpc(ui.id('h1'), 'status.get', {}, 5000).then(
    () => 'answer',
    (e) => e.message.slice(0, 200)
  )
  hx('h1', `kill -CONT ${pid}`, { user: 'root' })
  const back = Date.now()
  await until(
    'an answer after it runs again',
    () => rpc(ui.id('h1'), 'status.get', {}, 5000),
    90000,
    500
  )
  n.backMs = Date.now() - back
  n.server = hostState('h1').server
  await sleep(5000)
  n.cardAfter = (await card()).replace(/\s+/g, ' ')
  fs.writeFileSync(`${OUT}/marks-host.txt`, hx('h1', 'cat /tmp/record.txt'))
  must(n.server === want, `server is ${n.server}`)
}
await step(
  'switch while the UI is open: disconnect and connect',
  async (n) => {
    const tick = +hx('h1', 'until t=$(cat /tmp/tick) && [ -n "$t" ]; do sleep 0.05; done; echo $t')
    if (process.env.TIMING) {
      spawnSync('docker', ['cp', 'record.py', 'h1:/tmp/record.py'])
      spawnSync('docker', [
        'exec',
        '-d',
        '-u',
        'root',
        'h1',
        'python3',
        '/tmp/record.py',
        'host',
        '/tmp/record.txt'
      ])
      spawn(
        'python3',
        ['record.py', 'file', `${OUT}/marks-app.txt`, `${OUT}/app-${app.launches}.log`],
        { stdio: 'ignore', detached: true }
      )
      await until('the recorder', () => hx('h1', 'test -s /tmp/record.txt && echo yes'))
      await sleep(1000)
      if (process.env.HOLD) holdOldCheck(process.env.HOLD)
      if (process.env.BURST) burstDuringSwitch(n)
      if (process.env.POKE) pokeDuringSwitch(n, process.env.POKE)
      if (process.env.STUCK) {
        await stuckSwitch(n)
        return
      }
      n.edit = await switchWithEdit('UNSAVED', 1, true)
      n.held = hx('h1', 'cat /tmp/held.txt', { ok: false })
      await sleep(1500)
      fs.writeFileSync(`${OUT}/marks-host.txt`, hx('h1', 'cat /tmp/record.txt'))
      fs.writeFileSync(
        `${OUT}/marks-page.json`,
        JSON.stringify(await p().evaluate(() => pageMarks))
      )
    } else if (process.env.TYPING) {
      n.edit = await switchWithEdit('UNSAVED', 1)
    } else {
      await ui.disconnect('h1')
      n.connectMs = await ui.connect('h1')
    }
    await sleep(3000)
    const s = hostState('h1')
    Object.assign(n, brief(s))
    must(s.server === want, `server is ${s.server}, wanted ${want}`)
    n.ticks = +hx('h1', 'until t=$(cat /tmp/tick) && [ -n "$t" ]; do sleep 0.05; done; echo $t') - tick
    must(n.ticks > 0, 'the counter stopped')
  },
  { fatal: true }
)
if (PHASE === 'setup') await endSetup()
if (process.env.TIMING) {
  await quit()
  process.exit(0)
}
const pick = async (i) => {
  await ui.tabs().nth(i).click()
  await ui.term().waitFor()
}
await step('after the switch: same shell, counter still drawn, unsaved edit kept', async (n) => {
  await row(G)
  await pick(0)
  const again = await ui.run('h1', 'true')
  n.before = term.a
  n.after = again
  must(again === term.a, 'another shell')
  await pick(1)
  const t1 = Math.max(...[...(await ui.screen()).matchAll(/tick-(\d+)/g)].map((m) => +m[1]))
  await sleep(3000)
  const t2 = Math.max(...[...(await ui.screen()).matchAll(/tick-(\d+)/g)].map((m) => +m[1]))
  n.t1 = t1
  n.t2 = t2
  must(t2 > t1, 'the screen stands still')
  must((await hostRoot()) === HOST_ROOT, 'the host setting is lost')
  await p().keyboard.press('Control+c')
  await ui.fileTab('rows.txt').click()
  const text = () => p().locator('.monaco-editor:visible .view-lines').first().innerText()
  n.editAtOnce = /UNSAVED/.test(await text())
  await until('the unsaved edit', async () => /UNSAVED/.test(await text()), 15000, 20)
  await p().keyboard.press('Control+s')
  await until(
    'saved on the host',
    () => hx('h1', 'head -1 ~/demo/rows.txt') === 'UNSAVED row 1',
    15000
  )
})
async function reboot(h, n) {
  const up = Date.now()
  spawnSync('docker', ['restart', '-t', '5', h])
  await until('ssh after the reboot', () => sshWorks(h), 60000)
  n.bootMs = Date.now() - up
}
await step(
  'reboot the host: the app comes back by itself',
  async (n) => {
    await reboot('h1', n)
    const t = Date.now()
    await until(
      'the server is back',
      () => {
        const s = hostState('h1')
        return s.server !== 'none'
      },
      180000,
      1000
    )
    n.serverBackMs = Date.now() - t
    await until(
      'the host answers the app',
      () => rpc(ui.id('h1'), 'status.get', {}, 5000),
      180000,
      1000
    )
    n.appBackMs = Date.now() - t
    const s = hostState('h1')
    must(s.server === want, `server is ${s.server}`)
    await row(G)
    await ui.newTerminal()
    const r = await ui.run('h1', 'true')
    n.shell = r
    await sleep(2000)
    const d = hostState('h1')
    Object.assign(n, brief(d))
    must(d.daemon === wantDaemon, `terminals run on ${d.daemon}, wanted ${wantDaemon}`)
  },
  { fatal: true }
)
await step('the environment of a new terminal', async (n) => {
  await ui.run('h1', 'env | sort > /tmp/env.txt')
  const all = hx('h1', 'cat /tmp/env.txt')
  n.names = all
    .split('\n')
    .map((l) => l.split('=')[0])
    .join(' ')
  n.bun = all.split('\n').filter((l) => /BUN/i.test(l))
  n.server = hx(
    'h1',
    `tr '\\0' '\\n' < /proc/${hostState('h1').serverPid}/environ | grep -i bun || true`
  )
  await ui.run('h1', `echo "[$(printenv ${CACHE_VAR})]" > /tmp/value`)
  n.value = hx('h1', 'cat /tmp/value')
  must(n.value === (USERENV ? `[${USER_VALUE}]` : '[]'), n.value)
})
if (MODE.endsWith('-helpers')) {
  const SID = '11111111-2222-4333-8444-555555555555'
  const orcadDir = hx(
    'h1',
    `tr '\\0' ' ' < /proc/${hostState('h1').serverPid}/cmdline | grep -oE '/[^ ]*/orcad-0[^/ ]*/' | head -1`
  )
  await step('the helper scripts on the host', async (n) => {
    n.slot = orcadDir.replace(/.*orcad-/, 'orcad-')
    n.marked = hx('h1', `grep -l "^// @bun @bun-cjs" ${orcadDir}*.js | wc -l`, { ok: false })
    n.all = hx('h1', `ls ${orcadDir}*.js | wc -l`)
    must(bunMode ? n.marked === n.all && +n.all > 30 : n.marked === '0', `${n.marked} of ${n.all}`)
  })
  const now = Date.now()
  const line = (type, i, message) =>
    JSON.stringify({
      type,
      sessionId: SID,
      uuid: `aaaaaaaa-0000-4000-8000-00000000000${i}`,
      parentUuid: null,
      timestamp: new Date(now - 60000 + i * 1000).toISOString(),
      cwd: '/home/tester/demo',
      version: '2.1.280',
      gitBranch: 'main',
      message
    })
  const transcript = [
    line('user', 1, { role: 'user', content: 'Count the heliotrope lanterns' }),
    line('assistant', 2, {
      id: 'msg_made_up',
      role: 'assistant',
      model: 'claude-sonnet-4-5',
      content: [{ type: 'text', text: 'There are seven quixotic lanterns.' }],
      usage: { input_tokens: 1234, output_tokens: 567 }
    })
  ].join('\n')
  hx(
    'h1',
    `mkdir -p ~/.claude/projects/-home-tester-demo && cat > ~/.claude/projects/-home-tester-demo/${SID}.jsonl <<'EOF'\n${transcript}\nEOF`
  )
  const call = (m, params, ms) => rpc(ui.id('h1'), m, params, ms)
  await step('usage scan reads the made-up tokens', async (n) => {
    const usage = (method, params) =>
      call('usage.call', { method: `claudeUsage:${method}`, params }, 60000)
    await usage('setEnabled', { enabled: true })
    n.state = await usage('refresh', { force: true })
    await until(
      'the tokens',
      async () => {
        n.summary = await usage('getSummary', { scope: 'all', range: '7d' })
        return /1234/.test(JSON.stringify(n.summary)) && /567/.test(JSON.stringify(n.summary))
      },
      60000,
      1000
    )
  })
  await step('session history lists it', async (n) => {
    const r = await call('aiVault.listSessions', { force: true, limit: 50 }, 60000)
    n.found = JSON.stringify(r.sessions.find((s) => JSON.stringify(s).includes(SID))).slice(0, 400)
    must(/heliotrope/.test(n.found), 'not in the list')
  })
  await step('session search finds a word inside it', async (n) => {
    await call('aiVault.setSearchEnabled', { enabled: true })
    await until(
      'a hit',
      async () => {
        const r = await call(
          'aiVault.searchSessions',
          { query: 'quixotic', freshness: 'wait-until-current' },
          60000
        )
        n.hit = JSON.stringify(r).slice(0, 500)
        return n.hit.includes(SID)
      },
      90000,
      2000
    )
  })
  await step('PDF text from the installed worker', async (n) => {
    spawnSync('docker', ['cp', 'pdf-probe.cjs', 'h1:/tmp/pdf-probe.cjs'])
    const exe = hx('h1', `readlink /proc/${hostState('h1').serverPid}/exe`)
    n.says = hx(
      'h1',
      `${exe} ${bunMode ? '--orca-internal-child run-script' : ''} /tmp/pdf-probe.cjs ${orcadDir}google-pdf-text-worker-entry.js 2>&1 | tail -1`,
      { ok: false }
    )
    const r = JSON.parse(n.says)
    must(
      r.ok &&
        r.pages === 2 &&
        /quarterly zebra report/.test(r.text) &&
        /second page heron/.test(r.text),
      n.says
    )
    must(r.runtime === want, r.runtime)
  })
  await step('file watching has its own process and sees a change', async (n) => {
    await row(G)
    await p().keyboard.press('Control+Shift+E')
    hx('h1', 'echo x > ~/demo/seen-by-watcher.txt')
    const t = Date.now()
    await p()
      .locator('[data-file-explorer-row]:visible')
      .filter({ hasText: 'seen-by-watcher.txt' })
      .waitFor({ timeout: 30000 })
    n.ms = Date.now() - t
    n.watcher = hostState('h1')
      .procs.filter((x) => /watch/.test(x.cmd))
      .map((x) => `${x.exe.split('/').at(-1)} ${x.cmd.slice(-70)}`)
    must(n.watcher.length > 0, 'no watcher process')
  })
  await step('the chat journal on disk holds the answer', async (n) => {
    const chat = () => p().locator('[data-native-chat-root="true"]:visible').first()
    await p()
      .getByRole('button', { name: 'New tab', exact: true })
      .locator('visible=true')
      .first()
      .click()
    await p()
      .getByRole('menuitem', { name: /^Claude(?:\s|$)/i })
      .first()
      .click()
    await chat().waitFor({ timeout: 60000 })
    await chat().locator('[data-native-chat-prompt-editor="true"]').first().click()
    await p().keyboard.type('hello journal')
    await chat().getByRole('button', { name: 'Send', exact: true }).click()
    await chat().getByText('Stub reply.').first().waitFor({ timeout: 60000 })
    await sleep(3000)
    n.journal = hx(
      'h1',
      `python3 - <<'EOF'
import glob, os, sqlite3
for f in glob.glob(os.path.expanduser('~/.*/**/*'), recursive=True):
    try:
        if not os.path.isfile(f) or open(f, 'rb').read(15) != b'SQLite format 3': continue
        c = sqlite3.connect(f)
        if not c.execute("select 1 from sqlite_master where name='journal_items'").fetchone(): continue
        rows = [str(r) for r in c.execute('select payload_json from journal_items')]
        print(os.path.basename(f), 'items', len(rows), 'prompt', sum('hello journal' in r for r in rows), 'answer', sum('Stub reply.' in r for r in rows))
    except Exception as e: print('skip', os.path.basename(f), e)
EOF`,
      { ok: false }
    )
    must(/prompt [1-9]\d* answer [1-9]/.test(n.journal), n.journal)
  })
  await step('no cache files, and nothing in the logs about helpers', async (n) => {
    n.piles = hx('h1', 'find ~ -name "*.pile" 2>/dev/null | wc -l', { ok: false })
    n.log = hx(
      'h1',
      `grep -hiE "worker|entry not found|unavailable" ${orcadDir}orcad.log | cut -c1-200 | sort | uniq -c | head -20`,
      { ok: false }
    )
    n.desktopPiles = spawnSync(
      'bash',
      ['-c', `find ${HOME} ~ -name '*.pile' 2>/dev/null | wc -l`],
      {
        encoding: 'utf8'
      }
    ).stdout.trim()
    must(n.piles === '0', `${n.piles} cache files`)
  })
  await quit()
  process.exit(0)
}
if (MODE.endsWith('-drop')) {
  await row(G)
  await ui.newTerminal()
  await step('network drops of different lengths', async (n) => {
    n.back = []
    for (const s of [35, 42, 49, 56, 60, 63, 70, 77, 84, 60, 60]) {
      const a = await ui.run('h1', 'true')
      drop('h1', true)
      await sleep(s * 1000)
      drop('h1', false)
      const t = Date.now()
      await until('the host answers', () => rpc(ui.id('h1'), 'status.get', {}, 4000), 120000, 250)
      const ms = Date.now() - t
      const b = await ui.run('h1', 'true', 60000)
      n.back.push([s, ms, a === b])
      log('drop', s, ms, a === b)
      await sleep(5000)
    }
    must(
      n.back.every((x) => x[2]),
      'another shell'
    )
  })
  await quit()
  process.exit(0)
}
if (process.env.FRAMES) {
  const { floodFrames } = await import('./frames.mjs')
  if (process.env.FRAMES === 'on') {
    // Every step before this reads the DOM rows, which WebGL does not draw.
    await api('window.api.settings.set(arg)', { terminalGpuAcceleration: 'on' })
    await quit()
    await start()
    await sleep(8000)
  }
  await row(G)
  await ui.newTerminal()
  await step('flood frames: what the user really sees', async (n) => {
    n.arm = process.env.ARM
    n.host = brief(hostState('h1'))
    await floodFrames(
      p(),
      n,
      ui,
      (f) => hx('h1', `test -e /tmp/${f} && echo yes || echo no`) === 'yes'
    )
  })
  await quit()
  process.exit(0)
}
/** Key press to drawn letter, timed inside the page, 60 times. */
const typing = async (n) => {
  const keys = []
  await (await ui.term()).click()
  for (let i = 0; i < 60; i++) {
    const wait = p().evaluate(
      () =>
        new Promise((done) => {
          const rows = [...document.querySelectorAll('.xterm-screen .xterm-rows')].find(
            (r) => r.checkVisibility() && r.offsetParent
          )
          let t = 0
          let hidden = false
          const key = () => {
            t = performance.now()
            hidden = getComputedStyle(rows.closest('.xterm-screen')).opacity === '0'
          }
          const o = new MutationObserver(() => {
            if (!t) return
            o.disconnect()
            removeEventListener('keydown', key, true)
            done([performance.now() - t, hidden])
          })
          addEventListener('keydown', key, true)
          o.observe(rows, { childList: true, subtree: true, characterData: true })
          setTimeout(() => done([-1, hidden]), 3000)
        })
    )
    await sleep(40)
    await p().keyboard.press('x')
    const [ms, hidden] = await wait
    keys.push(Math.round(ms * 10) / 10)
    n.keysHidden = (n.keysHidden ?? 0) + Number(hidden)
    await sleep(120)
  }
  await p().keyboard.press('Control+u')
  await sleep(500)
  return keys
}
if (MODE.endsWith('-ab') && process.env.TYPING) {
  const count = Number(process.env.TYPING)
  const edits = Number(process.env.EDITS)
  await step(`editor: ${edits} more connects with an unsaved edit`, async (n) => {
    n.arm = process.env.ARM
    n.edits = []
    await row(G)
    await pick(0)
    await ui.type('seq 1 20000')
    await ui.see(/20000/)
    await pick(1)
    await ui.type('while :; do echo again-$RANDOM; sleep 0.2; done')
    await ui.see(/again-/)
    let line = 'UNSAVED row 1'
    for (let i = 0; i < edits; i++) {
      await ui.fileTab('rows.txt').click()
      await p().locator('.monaco-editor:visible .view-lines').first().click()
      await p().keyboard.press('Control+Home')
      await p().keyboard.type(`E${i}x `)
      line = `E${i}x ${line}`
      n.edits.push(await switchWithEdit(`E${i}x`, i % 2))
    }
    await p().locator('.monaco-editor:visible .view-lines').first().click()
    await p().keyboard.press('Control+s')
    n.saved = await until(
      'saved on the host',
      () => hx('h1', 'head -1 ~/demo/rows.txt') === line,
      15000
    )
    await pick(1)
    await p().keyboard.press('Control+c')
  })
  await step(`typing: ${count} starts of the app`, async (n) => {
    n.arm = process.env.ARM
    n.host = brief(hostState('h1'))
    must(n.host.server === want && n.host.daemon === wantDaemon, JSON.stringify(n.host))
    n.sessions = []
    for (let i = 0; i < count; i++) {
      await quit()
      await start()
      await until('the project', () => ui.row(G).isVisible(), 60000)
      await sleep(3000)
      await row(G)
      await ui.newTerminal()
      await ui.run('h1', 'true')
      n.sessions.push(await typing(n))
    }
    must(n.sessions.length === count && n.keysHidden === 0, 'a session is missing or covered')
    must(
      n.sessions.every((k) => k.every((x) => x > 0)),
      'a key was not drawn'
    )
  })
  await quit()
  process.exit(0)
}
skip.on = false
if (MODE.endsWith('-ab')) {
  await row(G)
  await ui.newTerminal()
  const COUNT = process.env.COUNT === '1'
  const REPEATS = Number(process.env.REPEATS ?? 120)
  if (process.env.PAIR) {
    await proof('this app with this server')
  }
  await step(`paired flood: ${REPEATS} times a million lines`, async (n) => {
    n.arm = process.env.ARM
    n.host = brief(hostState('h1'))
    must(n.host.server === want && n.host.daemon === wantDaemon, JSON.stringify(n.host))
    n.keys = await typing(n)
    if (COUNT) {
      n.counting = pictures('h1', false)
      must(n.counting > 0, 'no server connection to count on')
    }
    n.otherLayer = 0
    n.coveredLooks = 0
    n.ms = []
    n.bad = []
    n.meters = []
    must((await meter(p())) === 'measuring', 'no meter')
    const cpu = () => {
      const pid = hostState('h1').serverPid
      return hx('h1', `awk '{print ($14+$15)*10}' /proc/${pid}/stat`)
    }
    const cpuBefore = +cpu()
    const judge = (s, id) => {
      const lines = s.split('\n').map((l) => l.trimEnd())
      while (lines.length && !lines.at(-1)) lines.pop()
      const at = lines.indexOf(`done-${id}-42`)
      if (at < 5) return `marker on line ${at}`
      for (let i = 1; i <= at; i++)
        if (lines[at - i] !== String(1000001 - i)) return `line ${at - i} is ${lines[at - i]}`
      if (lines.length !== at + 2 || !lines.at(-1).endsWith('$'))
        return `after the marker: ${lines.slice(at + 1)}`
      return ''
    }
    // The verdict is on the layer that the user sees; the terminal under a copied frame is compared beside it.
    const look = async (id) => {
      const l = await ui.layers()
      const wrong = judge(l.seen, id)
      n.coveredLooks += Number(l.hidden)
      n.otherLayer += Number(Boolean(wrong) !== Boolean(judge(l.under, id)))
      return wrong
    }
    const FORCED = process.env.FORCED === 'true'
    n.lines = []
    n.pos = []
    n.odd = []
    n.asked = []
    n.queries = []
    const count = (r) => r.repeats + r.missing + r.changed
    let known = await p().evaluate(() => __meter.at.gaps)
    n.gapsAtFirst = known
    const outside = async (name) => {
      const now = await p().evaluate(() => ({ gaps: __meter.at.gaps, log: __meter.at.log }))
      if (now.gaps !== known || now.log.some((x) => x[1] === 'gaps' || x[1] === 'gap covered')) {
        n.outside.push([name, now.gaps - known])
        fs.writeFileSync(`${OUT}/outside-${name}.json`, JSON.stringify(now.log))
      }
      known = now.gaps
    }
    if (FORCED) for (const f of ['ask.py', 'ask4.py']) execFileSync('docker', ['cp', f, `h1:/usr/local/bin/${f}`])
    {
      // The checks themselves: a host program repeats eleven numbers, then leaves nine out.
      // More than the made-up fault is a finding: its record is kept, it counts, and the check is tried again, twice at most.
      n.checks = {}
      // A gap that opens before the first flood or between two would show only as a gap covered later, so its record is kept.
      n.outside = []
      n.found = []
      for (const [k, from] of [['repeats', 999490], ['missing', 999510]]) {
        for (let tries = 0; ; tries++) {
          const id = `c${k}${Date.now().toString(36)}`
          await p().evaluate(() => { __meter.at.log.length = 0 })
          await ui.type(`seq 1 999500; seq ${from} 1000000; echo done-${id}-$((40+2))`)
          await ui.see(new RegExp(`done-${id}-42`), 25000)
          await sleep(600)
          const r = await p().evaluate((id) => __meter.lines(id), id)
          await outside(`${k}-${tries}`)
          n.checks[k] = r
          const all = r.repeats + r.missing + r.changed
          if (r[k] === 1 && all === 1) break
          must(r[k] >= 1 && tries < 2, `the line check: ${JSON.stringify(r)}`)
          n.found.push({ check: k, tries, r })
          fs.writeFileSync(`${OUT}/check-${k}-${tries}.json`, JSON.stringify({ id, r, log: await p().evaluate(() => __meter.at.log) }))
        }
      }
    }
    n.starts = []
    for (let i = 0; i < REPEATS; i++) {
      const id = `f${i}x${Date.now().toString(36)}`
      const t = Date.now()
      n.starts.push(t)
      await p().evaluate(() => globalThis.__meter.start())
      const ask = FORCED && i % 3 !== 0
      await outside(`before-${i}`)
      if (KINDS4) await p().evaluate(() => { __meter.asks4Start(); globalThis.__asks0 = structuredClone(__meter.asks4) })
      const at0 = await p().evaluate(() => { const { log, ...now } = __meter.at; log.length = 0; return now })
      await ui.type(`${ask ? `python3 /usr/local/bin/${KINDS4 ? 'ask4' : 'ask'}.py /tmp/${id}.ask` : 'seq 1 1000000'}; echo x > /tmp/${id}; echo done-${id}-$((40+2))`)
      let froze = false
      try {
        await ui.see(new RegExp(`done-${id}-42`), 25000)
      } catch {
        froze = true
      }
      const ms = Date.now() - t
      await sleep(600)
      n.meters.push(await p().evaluate(() => globalThis.__meter.stop()))
      const wrong = await look(id)
      const r = await p().evaluate((id) => __meter.lines(id), id)
      n.lines.push([r.rows, r.repeats, r.missing, r.changed, r.top])
      if (KINDS4) (n.prompts ??= []).push(r.after ?? null)
      n.pos.push(await p().evaluate((a) => ['pictures', 'across', 'shown', 'gaps', 'blocks', 'near', 'nearRepeats', 'nearMissing', 'nearEvicted', 'evictions', 'acrossDrawn', 'acrossCovered', 'acrossEvicted', 'nearBehind'].map((k) => __meter.at[k] - a[k]), at0))
      known += n.pos.at(-1)[3]
      must(n.pos.at(-1)[4] > 0, 'positions are not recorded')
      if (ask && KINDS4) {
        n.asked.push(hx('h1', `cat /tmp/${id}.ask`, { ok: false }))
        const { got, back, log } = await p().evaluate((a) => { const less = (x, y) => Object.fromEntries(Object.entries(x).map(([k, v]) => [k, v - (y?.[k] ?? 0)])); const q = __meter.asks4, was = globalThis.__asks0; return { got: less(q.got, was?.got), back: less(q.back, was?.back), log: __meter.at.log } })
        const at = log.filter((x) => x[1] === 'query4' && x[3] !== null).map((x) => log.indexOf(x)), pics = log.map((x, i) => (x[1] === 'picture' ? i : -1)).filter((i) => i >= 0)
        n.queries.push({ got, back, pictures: pics.length, before: pics.length ? at.filter((i) => i < pics[0]).length : 0, after: pics.length ? at.filter((i) => i > pics[0]).length : 0 })
        const total = Object.values(got).concat(Object.values(back)).reduce((x, y) => x + y, 0)
        if (total !== 32) fs.writeFileSync(`${OUT}/asks-${i}.json`, JSON.stringify({ id, queries: n.queries.at(-1), asked: n.asked.at(-1), log }))
      } else if (ask) {
        n.asked.push(hx('h1', `cat /tmp/${id}.ask`, { ok: false }))
        n.queries.push(await p().evaluate((a) => ['status', 'attributes', 'statusOut', 'attributesOut', 'statusCovered', 'attributesCovered', 'statusEvicted', 'attributesEvicted', 'statusGiven', 'attributesGiven', 'statusMade', 'attributesMade'].map((k) => __meter.at[k] - a[k]), at0))
        const [s, a, so, ao] = n.queries.at(-1)
        // Each lost query or answer leaves its record, so its place can be read and not guessed.
        if (s !== 6 || a !== 5 || so !== 6 || ao !== 5) fs.writeFileSync(`${OUT}/asks-${i}.json`, JSON.stringify({ id, queries: n.queries.at(-1), log: await p().evaluate(() => __meter.at.log) }))
      }
      // The record of every joint where the app drew held output over a newer picture: the judge needs it as proof for that very spot.
      if (n.pos.at(-1)[13]) fs.writeFileSync(`${OUT}/behind-${i}.json`, JSON.stringify({ id, r, log: await p().evaluate(() => __meter.at.log) }))
      const near = n.pos.at(-1)[6] + n.pos.at(-1)[7] + n.pos.at(-1)[3]
      if (count(r) || wrong || near) {
        const log = await p().evaluate(() => __meter.at.log)
        if (!(froze || wrong) && count(r)) await sleep(5000)
        const later = await p().evaluate((id) => __meter.lines(id), id)
        n.odd.push({ at: i, ask, r, pos: n.pos.at(-1), later: froze || wrong ? null : { repeats: later.repeats, missing: later.missing, changed: later.changed } })
        fs.writeFileSync(`${OUT}/odd-${i}.json`, JSON.stringify({ id, r, later, log }))
      }
      if (!froze) n.ms.push(ms)
      if (froze || wrong) {
        const b = {
          at: i,
          froze,
          wrong,
          finishedOnHost: hx('h1', `test -e /tmp/${id} && echo yes || echo no`),
          tail: (await ui.screen()).trim().split('\n').slice(-4)
        }
        await shot(`bad-${i}`)
        await sleep(5000)
        b.later = await look(id)
        n.bad.push(b)
        log('BAD', b)
        fs.writeFileSync(`${OUT}/bad.json`, JSON.stringify(n.bad, null, 1))
        await ui.newTerminal()
        must((await meter(p())) === 'measuring', 'no meter')
      }
    }
    await outside('after')
    n.serverCpuMs = +cpu() - cpuBefore
    if (COUNT) {
      fs.writeFileSync(`${OUT}/pictures.json`, JSON.stringify(pictures('h1', true)))
    }
    n.freezes = n.bad.filter((b) => b.froze).length
    must(
      n.meters.every((m) => m.gap > 0 && m.ready),
      'a run was not measured'
    )
    must(n.ms.length + n.freezes === REPEATS, 'not every repeat was judged')
    must(n.bad.length === 0, `${n.bad.length} of ${REPEATS} ended on a wrong screen`)
  })
  if (process.env.PAIR) await proof('still the same server')
  if (process.env.FORCED === 'true') await (await import('./events.mjs')).events({ p, step, brief, G, row })
  if (process.env.FORCED === 'true' && REPEATS < 45 && MODE === 'node-ab' && /\/7-both$/.test(OUT)) await step('the app stands still during a flood', (n) => import('./deadclient.mjs').then((m) => m.deadClient(n)))
  await quit()
  process.exit(0)
}
const FIX = MODE.includes('fix')
if (FLOOD) {
  await row(G)
  await ui.newTerminal()
  const stalls = []
  await step('flood: 120 times a million lines', async (n) => {
    n.ms = []
    const healthy = {
      app: await inApp(p()).catch((e) => e.message),
      server: bunMode ? '' : inServer('h1')
    }
    fs.writeFileSync(`${OUT}/healthy.json`, JSON.stringify(healthy, null, 1))
    log('inside', JSON.stringify(healthy).slice(0, 300))
    log('trace', await trace(p(), FIX))
    for (let i = 0; i < 120; i++) {
      const t = Date.now()
      try {
        await ui.run('h1', 'seq 1 1000000', 25000)
        n.ms.push(Date.now() - t)
      } catch {
        const look = async () => ({
          drawn: (await ui.screen()).trim().split('\n').at(-1),
          read: JSON.stringify(
            await rpc(ui.id('h1'), 'terminal.read', {
              terminal: (await rpc(ui.id('h1'), 'terminal.list')).terminals.at(-1).handle
            }).catch((e) => e.message)
          ).slice(-330),
          seq: hx(
            'h1',
            'for x in $(pgrep -x seq); do echo $x $(cat /proc/$x/wchan) $(grep State /proc/$x/status); done',
            { ok: false }
          ),
          sockets: hx('h1', 'ss -tnpm', { ok: false, user: 'root' })
            .split('\n')
            .filter((l) => !l.startsWith('State'))
            .map((l) => l.replace(/\s+/g, ' ').slice(0, 260))
        })
        const s = {
          at: i,
          order: await p().evaluate(() => globalThis.__order),
          first: await look()
        }
        s.app = await inApp(p()).catch((e) => e.message)
        s.server = bunMode ? 'no inspector' : inServer('h1')
        const heads = (await rpc(ui.id('h1'), 'terminal.list')).terminals
        s.reads = []
        for (const t of heads)
          s.reads.push(
            await rpc(ui.id('h1'), 'terminal.read', { terminal: t.handle }).then(
              (r) => [t.handle, r.terminal.tail.slice(-3)],
              (e) => e.message
            )
          )
        await shot(`stall-${i}`)
        await sleep(5000)
        s.later = await look()
        await p().keyboard.press('Shift')
        await sleep(1500)
        s.afterShift = (await ui.screen()).trim().split('\n').at(-1)
        await p().keyboard.press('Enter')
        await sleep(3000)
        s.afterEnter = (await ui.screen()).trim().split('\n').at(-1)
        await ui.newTerminal()
        log('trace', await trace(p(), FIX))
        s.otherTerminal = await ui.run('h1', 'true', 10000).catch((e) => e.message.slice(0, 80))
        stalls.push(s)
        fs.writeFileSync(`${OUT}/stalls.json`, JSON.stringify(stalls, null, 1))
        log('STALL', i, s.first.drawn, s.afterShift, s.afterEnter, s.otherTerminal)
      }
    }
    n.stalls = stalls.length
    must(stalls.length === 0, `${stalls.length} of 120 stood still`)
  })
  await quit()
  process.exit(0)
}
await step('new workspace on a git worktree', async (n) => {
  await ui.newWorkspace('demo', 'feature-one', 'Create worktree')
  n.worktrees = hx('h1', 'git -C ~/demo worktree list | wc -l')
  must(n.worktrees === '2', 'no worktree on the host')
  await row('feature-one')
  await sleep(2000)
  n.opens = await p().locator('[data-active="true"]:visible').first().innerText()
  await ui.newTerminal()
  await ui.type('pwd > /tmp/where')
  await sleep(1000)
  n.dir = hx('h1', 'cat /tmp/where')
  must(/feature-one/.test(n.dir), n.dir)
})
await step('new workspace in the plain folder', async (n) => {
  const c = await ui.rows().count()
  await ui.newWorkspace('plain', 'folder-two', 'Create workspace')
  n.rows = [c, await ui.rows().count()]
  await row('folder-two')
  await sleep(2000)
  n.opens = await p().locator('[data-active="true"]:visible').first().innerText()
  await ui.newTerminal()
  await ui.type('pwd > /tmp/where')
  await sleep(1000)
  n.dir = hx('h1', 'cat /tmp/where')
  must(/plain/.test(n.dir), n.dir)
})
await step('terminal: colour', async (n) => {
  await row(G)
  await ui.newTerminal()
  await ui.type(
    String.raw`printf '\033[31mRED\033[0m \033[38;5;46mC256\033[0m \033[38;2;10;200;250mTRUE\033[0m \033[1;4mBOLD\033[0m\n'`
  )
  await ui.see(/^RED C256 TRUE BOLD/m)
  n.colours = await p()
    .locator('.terminal-pane-root:visible .xterm-rows:visible span')
    .evaluateAll((els) =>
      els
        .filter((e) => /^(RED|C256|TRUE|BOLD)$/.test(e.textContent.trim()))
        .map((e) => {
          const c = getComputedStyle(e)
          return [e.textContent.trim(), c.color, c.fontWeight, c.textDecorationLine]
        })
    )
  must(n.colours.length === 4 && new Set(n.colours.map((c) => c[1])).size === 4, 'colours missing')
  n.term = (await ui.run('h1', 'echo $TERM-$COLORTERM > /tmp/term'), hx('h1', 'cat /tmp/term'))
})
await step('terminal: Unicode in and out', async (n) => {
  const t = 'h\u00e9llo \u4f60\u597d \u{1F680} \u043f\u0440\u0438\u0432\u0435\u0442'
  await ui.type(`echo '${t}' | tee /tmp/uni`)
  await until('text on the host', () => hx('h1', 'cat /tmp/uni') === t)
  const s = await ui.see(/h\u00e9llo/)
  n.drawn = s
    .split('\n')
    .filter((l) => l.includes('h\u00e9llo'))
    .at(-1)
  must(
    /\u4f60\s?\u597d/.test(n.drawn) &&
      n.drawn.includes('\u{1F680}') &&
      n.drawn.includes('\u043f\u0440\u0438\u0432\u0435\u0442'),
    'drawn wrong'
  )
})
await step('terminal: resize', async (n) => {
  const size = async () => {
    await ui.run('h1', 'stty size > /tmp/size')
    return hx('h1', 'cat /tmp/size')
  }
  n.wide = await size()
  await p().keyboard.press('Control+b')
  await sleep(1500)
  n.other = await size()
  await p().keyboard.press('Control+b')
  await sleep(1500)
  n.back = await size()
  must(n.wide !== n.other && n.wide === n.back, 'size did not follow')
})
await step('terminal: scrollback', async (n) => {
  await ui.run('h1', 'clear; seq -f line-%g 1 2000')
  await ui.term().hover()
  for (let i = 0; i < 60; i++) {
    await p().mouse.wheel(0, -900)
    await sleep(80)
  }
  const s = await ui.screen()
  n.top = /line-\d+/.exec(s)?.[0]
  must(+n.top?.slice(5) < 1900, 'did not scroll')
  await p().keyboard.press('End')
  await ui.type('')
})
await step('terminal: large output', async (n) => {
  const t = Date.now()
  await ui.run('h1', 'seq 1 1000000', 180000)
  n.ms = Date.now() - t
  n.after = await ui.run('h1', 'true')
  Object.assign(n, brief(hostState('h1')))
})
await step('terminal: Ctrl+C', async (n) => {
  await ui.type('yes flood')
  await sleep(3000)
  const t = Date.now()
  await p().keyboard.press('Control+c')
  await until('yes is gone', () => hx('h1', 'pgrep -x yes || true') === '', 15000)
  n.stopMs = Date.now() - t
  await ui.run('h1', 'true')
  await ui.type('sleep 500')
  await sleep(500)
  await p().keyboard.press('Control+c')
  await ui.run('h1', 'true')
})
await step(
  'close and reopen the app: same shell',
  async (n) => {
    await ui.type('export KEEP=kept2')
    const a = await ui.run('h1', 'true')
    const before = hostState('h1')
    await quit()
    await sleep(5000)
    const mid = hostState('h1')
    n.whileClosed = brief(mid)
    must(mid.serverPid === before.serverPid, 'the server went away with the app')
    policy(policies)
    await start()
    await until('the host answers', () => rpc(ui.id('h1'), 'status.get', {}, 5000), 90000, 1000)
    await row(G)
    let b
    const c = await ui.tabs().count()
    n.tabs = c
    for (let i = 0; i < c && b !== a; i++) {
      await ui.tabs().nth(i).click()
      await sleep(1500)
      if (await ui.term().isVisible()) {
        b = await ui.run('h1', 'true').catch((e) => e.message)
      }
    }
    n.before = a
    n.after = b
    must(a === b, 'another shell')
    const s = hostState('h1')
    must(s.server === want, `server is ${s.server}`)
  },
  { fatal: true }
)
await step('files: tree, edit, save', async (n) => {
  await row(G)
  await openFile('greet.js', 'src')
  await p().locator('.monaco-editor:visible .view-lines').first().click()
  await p().keyboard.press('Control+End')
  await p().keyboard.type('// edited in Orca')
  await p().keyboard.press('Control+s')
  await until('saved', () => hx('h1', 'cat ~/demo/src/greet.js').includes('// edited in Orca'))
})
await step('files: outside change in a clean file is shown', async (n) => {
  hx('h1', "sed -i 's/Hello/Howdy/' ~/demo/src/greet.js")
  const t = Date.now()
  await until(
    'new text in the editor',
    async () =>
      /Howdy/.test(await p().locator('.monaco-editor:visible .view-lines').first().innerText()),
    30000
  )
  n.ms = Date.now() - t
})
await step('files: outside change while editing asks first', async () => {
  await p().locator('.monaco-editor:visible .view-lines').first().click()
  await p().keyboard.press('Control+End')
  await p().keyboard.type(' mine')
  hx('h1', "sed -i 's/Howdy/Hey/' ~/demo/src/greet.js")
  await p().getByRole('alert').filter({ hasText: 'changed on disk' }).waitFor({ timeout: 30000 })
  await p().getByRole('alert').getByRole('button', { name: 'Reload from Disk' }).first().click()
  await until('disk text', async () =>
    /Hey/.test(await p().locator('.monaco-editor:visible .view-lines').first().innerText())
  )
})
await step('files: a file made outside appears in the tree', async (n) => {
  hx('h1', 'echo x > ~/demo/outside.txt')
  const t = Date.now()
  await p()
    .locator('[data-file-explorer-row]:visible')
    .filter({ hasText: 'outside.txt' })
    .waitFor({ timeout: 30000 })
  n.ms = Date.now() - t
})
await step('search: text in files', async (n) => {
  await p().keyboard.press('Control+Shift+F')
  const i = p().locator('[data-file-search-input="true"]:visible')
  await i.fill('needle_')
  await i.press('Control+Enter')
  await p().locator('[data-combined-search-results]').getByText('values.py').first().waitFor()
  await until('two matches', async () => {
    n.matches = await p()
      .locator('[data-combined-search-results] [aria-label^="Line "]')
      .evaluateAll((e) => e.map((x) => x.getAttribute('aria-label')))
    return n.matches.length === 2
  })
})
await step('source control: diff, stage, commit', async (n) => {
  await p().keyboard.press('Control+Shift+G')
  const e = (f, area) =>
    p()
      .locator(
        `[data-testid="source-control-entry"][data-source-control-path="${f}"]${area ? `[data-source-control-area="${area}"]` : ''}:visible`
      )
      .first()
  await e('src/greet.js').click()
  await p().locator('.monaco-diff-editor:visible').first().waitFor()
  await until(
    'both sides',
    async () =>
      /Hello/.test(
        await p().locator('.original-in-monaco-diff-editor:visible').first().innerText()
      ) &&
      /Hey/.test(await p().locator('.modified-in-monaco-diff-editor:visible').first().innerText())
  )
  await shot('scm-diff')
  await e('src/greet.js').hover()
  const s = e('src/greet.js')
    .getByRole('button', { name: /^Stage/ })
    .first()
  await s.focus()
  await p().keyboard.press('Enter')
  await e('src/greet.js', 'staged').waitFor()
  await p().getByRole('textbox', { name: 'Commit message' }).fill('Change the greeting')
  await p().getByRole('button', { name: 'Commit', exact: true }).click()
  await until(
    'the commit',
    () => hx('h1', 'git -C ~/demo log -1 --format=%s') === 'Change the greeting'
  )
  n.files = hx('h1', 'git -C ~/demo show --stat --format= HEAD | head -1')
  must(/greet\.js/.test(n.files), n.files)
})
hx(
  'h1',
  'mkdir -p ~/site && echo "<title>Lab page</title><body style=background:#cfe><h1>Hello from h1</h1><button onclick=\\"document.title=\'clicked\';this.textContent=\'Clicked\'\\">Press</button>" > ~/site/index.html',
  { ok: false }
)
const serveSite = () =>
  spawnSync('docker', [
    'exec',
    '-d',
    '-u',
    'tester',
    'h1',
    'python3',
    '-m',
    'http.server',
    '8123',
    '--bind',
    '127.0.0.1',
    '-d',
    '/home/tester/site'
  ])
await step('browser: a page on the host in the desktop browser pane', async (n) => {
  serveSite()
  await sleep(1000)
  await row(G)
  await p().keyboard.press('Control+Shift+B')
  const a = p()
    .getByPlaceholder('Search or enter URL')
    .or(p().getByRole('textbox', { name: 'Search or enter URL' }))
    .locator('visible=true')
    .first()
  await a.fill('http://127.0.0.1:8123/')
  await a.press('Enter')
  n.egress = await p()
    .locator('[data-testid="ssh-egress-indicator"]:visible')
    .first()
    .innerText({ timeout: 5000 })
    .catch(() => 'none')
  await ui.fileTab('Lab page').waitFor({ timeout: 30000 })
})
const made = () => JSON.parse(hx('h1', 'cat /tmp/tab.json'))
await step('browser: an agent command in the host terminal opens a page', async (n) => {
  await ui.tabs().first().click()
  await ui.newTerminal()
  await ui.type(
    'orca browser tab create --url http://127.0.0.1:8123/ --json > /tmp/tab.json 2>&1; orca browser snapshot > /tmp/snap.txt 2>&1; echo made-$((1+1))'
  )
  await ui.see(/made-2/, 90000)
  must(made().ok, 'refused')
  n.snapshot = hx('h1', 'cat /tmp/snap.txt').split('\n').slice(1).join(' | ').slice(0, 200)
  must(/Hello from h1/.test(n.snapshot), 'the page is not in the snapshot')
  n.closed = hx(
    'h1',
    `~/.orca/cli/bin/orca browser tab close --page ${made().result.browserPageId} 2>&1 | tail -1`,
    { ok: false }
  )
})
await step("browser: a page drawn by the host's own Chromium (Server, streamed)", async (n) => {
  await ui.openSettings(/^Browser/)
  const o = p()
    .getByRole('radio', { name: 'Server (streamed)' })
    .or(p().getByRole('button', { name: 'Server (streamed)' }))
    .first()
  await o.scrollIntoViewIfNeeded()
  await o.click()
  await until(
    'saved',
    async () => (await api('window.api.settings.get()')).browserClientHostedRemoteEnabled === false
  )
  await ui.clear()
  await row(G)
  await p().keyboard.press('Control+Shift+B')
  const a = p()
    .getByRole('textbox', { name: /Search or enter URL|address/i })
    .or(p().getByPlaceholder('Search or enter URL'))
    .locator('visible=true')
    .first()
  await a.fill('http://127.0.0.1:8123/')
  await a.press('Enter')
  await sleep(6000)
  n.streamed = await p().locator('[data-testid="remote-browser-pane"]:visible').count()
  n.hostPages = hx(
    'h1',
    'for u in $(ss -Hltnp | grep -o "127.0.0.1:[0-9]*.*chromium" | grep -o "^[0-9.:]*"); do curl -s -m 3 http://$u/json | grep -o "\"url\": \"http[^\"]*\""; done',
    { user: 'root', ok: false }
  )
  await shot('streamed')
  await ui.openSettings(/^Browser/)
  const back = p()
    .getByRole('radio', { name: 'This device' })
    .or(p().getByRole('button', { name: 'This device' }))
    .first()
  await back.scrollIntoViewIfNeeded()
  await back.click()
  await ui.clear()
  must(n.streamed > 0, 'not drawn by the host')
})
const chat = () => p().locator('[data-native-chat-root="true"]:visible').first()
const say = async (t) => {
  await chat().locator('[data-native-chat-prompt-editor="true"]').first().click()
  await p().keyboard.type(t)
  await chat().getByRole('button', { name: 'Send', exact: true }).click()
}
await step('agent chat: start, answer', async (n) => {
  await row(G)
  await p()
    .getByRole('button', { name: 'New tab', exact: true })
    .locator('visible=true')
    .first()
    .click()
  await p()
    .getByRole('menuitem', { name: /^Claude(?:\s|$)/i })
    .first()
    .click()
  await chat().waitFor({ timeout: 60000 })
  await say('hello there')
  await chat().getByText('Stub reply.').first().waitFor({ timeout: 60000 })
  n.launches = hx('h1', 'grep -c input-format ~/stub.jsonl || true')
})
await step('agent chat: stop a running turn, then go on', async (n) => {
  await say('a slow one')
  await chat().locator('[data-native-chat-critical-action="stop"]').waitFor()
  await sleep(1500)
  await chat().locator('[data-native-chat-critical-action="stop"]').click()
  await until(
    'stopped',
    async () => (await chat().getAttribute('data-native-chat-working')) !== 'true'
  )
  must(/interrupt/.test(hx('h1', 'cat ~/stub.jsonl.requests.jsonl')), 'the agent got no interrupt')
  await say('and again')
  await until(
    'second answer',
    async () => (await chat().getByText('Stub reply.').count()) >= 2,
    60000
  )
})
await step('agent chat: close and reopen the app, resume', async (n) => {
  await quit()
  policy(policies)
  await start()
  await until('the host answers', () => rpc(ui.id('h1'), 'status.get', {}, 5000), 90000, 1000)
  await row(G)
  for (let i = 0; i < (await ui.tabs().count()); i++) {
    await ui.tabs().nth(i).click()
    await sleep(700)
    if (await chat().isVisible()) {
      break
    }
  }
  await until('history', async () => (await chat().getByText('Stub reply.').count()) >= 2, 30000)
  await say('after reopening')
  await until(
    'third answer',
    async () => (await chat().getByText('Stub reply.').count()) >= 3,
    60000
  )
})
await step('settings reach the host', async (n) => {
  n.keys = Object.keys((await rpc(ui.id('h1'), 'settings.get')).settings).length
  n.root = await hostRoot()
  must(n.root === HOST_ROOT, 'the host setting is lost')
  await ui.hostsPage()
  await shot('hosts-page')
  n.card = (await ui.card('h1').innerText()).replace(/\s+/g, ' ')
  await ui.clear()
})
await step('two hosts at once', async (n) => {
  await ui.addHost('h2')
  n.connectMs = await ui.connect('h2')
  await ui.addProject('h2', '/home/tester/plain', 'folder')
  await ui.clear()
  log(await ui.rows().allInnerTexts())
  await ui.rows().last().click()
  await sleep(1500)
  if (
    !(await ui
      .term()
      .isVisible()
      .catch(() => false))
  ) {
    await ui.newTerminal()
  }
  n.h2 = await ui.run('h2', 'hostname > /tmp/hn')
  must(hx('h2', 'cat /tmp/hn') === 'h2', 'wrong host')
  await row(G)
  await ui.newTerminal()
  await ui.run('h1', 'hostname > /tmp/hn')
  must(hx('h1', 'cat /tmp/hn') === 'h1', 'wrong host')
  n.states = [brief(hostState('h1')), brief(hostState('h2'))]
})
await step('network drop of 60 s: same shell afterwards', async (n) => {
  await ui.type('export KEEP=kept3')
  const a = await ui.run('h1', 'true')
  await ui.type('for i in $(seq 1 90); do echo drop-$i; sleep 1; done')
  await ui.see(/drop-3/)
  drop('h1', true)
  await sleep(60000)
  await shot('during-drop')
  drop('h1', false)
  const t = Date.now()
  await until('the host answers', () => rpc(ui.id('h1'), 'status.get', {}, 5000), 120000, 1000)
  n.backMs = Date.now() - t
  await ui.see(/drop-90/, 60000)
  const b = await ui.run('h1', 'true')
  n.a = a
  n.b = b
  must(a === b, 'another shell')
  const s = hostState('h1')
  Object.assign(n, brief(s))
  must(s.server === want, `server is ${s.server}`)
})
await step('reboot with a chat and a terminal open', async (n) => {
  await reboot('h1', n)
  await until('the host answers', () => rpc(ui.id('h1'), 'status.get', {}, 5000), 180000, 1000)
  await row(G)
  await ui.newTerminal()
  n.shell = await ui.run('h1', 'true')
  const s = hostState('h1')
  Object.assign(n, brief(s))
  must(s.server === want && s.daemon === wantDaemon, `${s.server}/${s.daemon}`)
  for (let i = 0; i < (await ui.tabs().count()); i++) {
    await ui.tabs().nth(i).click()
    await sleep(700)
    if (await chat().isVisible()) {
      break
    }
  }
  await say('after the reboot')
  await until('answer', async () => (await chat().getByText('Stub reply.').count()) >= 4, 60000)
})
await step('opt out in settings: back to Node, same shell', async (n) => {
  await row(G)
  await ui.newTerminal()
  await ui.type('export KEEP=kept4')
  const a = await ui.run('h1', 'true')
  await ui.openSettings(/Experimental/)
  const sw = p().getByRole('switch', { name: 'Toggle Bun AOT runtime' })
  await sw.evaluate((e) => e.scrollIntoView({ block: 'center' }))
  await sleep(500)
  await sw.click()
  await until(
    'saved',
    async () => (await api('window.api.settings.get()')).experimentalBunAotRuntimeOptOut === true
  )
  await ui.clear()
  await ui.disconnect('h1')
  n.connectMs = await ui.connect('h1')
  await sleep(3000)
  const s = hostState('h1')
  Object.assign(n, brief(s))
  must(s.server === 'node', `server is ${s.server}`)
  await row(G)
  let b
  for (let i = (await ui.tabs().count()) - 1; i >= 0 && b !== a; i--) {
    await ui.tabs().nth(i).click()
    await sleep(1500)
    if (await ui.term().isVisible()) {
      b = await ui.run('h1', 'true').catch((e) => e.message)
    }
  }
  n.a = a
  n.b = b
  must((await hostRoot()) === HOST_ROOT, 'the host setting is lost')
  must(a === b, 'another shell')
  n.copyLeft = fs.existsSync(`${UD}/bun-linux-server`)
  must(!n.copyLeft, 'the desktop still has the Bun download')
})
await step('delete a workspace', async (n) => {
  await ui.row('feature-one').click({ button: 'right' })
  await p()
    .getByRole('menuitem', { name: /^Delete/ })
    .first()
    .click()
  const d = p().getByRole('dialog').or(p().getByRole('alertdialog'))
  n.asks = (await d.innerText()).replace(/\s+/g, ' ').slice(0, 400)
  await shot('delete-dialog')
  n.trees = hx('h1', 'git -C ~/demo worktree list')
  await d
    .getByRole('button', { name: /^(Delete|Force delete)/ })
    .last()
    .click()
  await until(
    'gone from the host',
    () => !/feature-one/.test((n.left = hx('h1', 'git -C ~/demo worktree list'))),
    30000
  ).catch(async (e) => {
    n.says = (
      await p().locator('[data-sonner-toast]:visible, [role=alert]:visible').allInnerTexts()
    )
      .join(' | ')
      .slice(0, 400)
    throw e
  })
})
const names = (h) =>
  hostState(h)
    .procs.map(
      (x) =>
        `${x.exe.split('/').at(-1)} ${x.cmd
          .replace(/0\.1\.0\+\w+/g, 'V')
          .replace(/\/home\/tester\/|\/usr\/lib\/chromium\//g, '')
          .slice(0, 110)}`
    )
    .sort()
const listening = (h) =>
  hx(h, "ss -Hltnp | awk '{print $4, $6}'", { user: 'root', ok: false }).split('\n')
await step('what stays after disconnecting', async (n) => {
  await ui.disconnect('h1')
  await sleep(5000)
  n.procs = names('h1')
  n.sshSessions = hx('h1', 'pgrep -fc "[s]shd: tester" || true', { ok: false })
})
await step('close every tab', async (n) => {
  await ui.connect('h1')
  await sleep(2000)
  n.closed = 0
  for (const w of [G, 'folder-two', 'plain']) {
    await row(w)
    await sleep(1000)
    for (let i = 0; i < 25; i++) {
      const x = p().locator('[data-tab-close-button="true"]:visible').first()
      const t = p().locator('[data-active]:visible').first()
      if (!(await t.count())) break
      await t.hover()
      await x.click({ force: true })
      await sleep(500)
      const c = p()
        .locator('[role=dialog]:visible, [role=alertdialog]:visible')
        .getByRole('button', { name: /^(Stop and close|Stop|Close anyway|Don't Save|Close tab)/ })
        .first()
      if (await c.isVisible().catch(() => false)) await c.click()
      await sleep(500)
      n.closed++
    }
  }
  await until(
    'no terminals on the host',
    async () => (await rpc(ui.id('h1'), 'terminal.list')).terminals.length === 0,
    15000
  )
})
await step('stop and remove the server from the host', async (n) => {
  await ui.hostsPage()
  await p().getByRole('button', { name: 'More actions for h1' }).first().click()
  n.menu = await p().getByRole('menuitem').allInnerTexts()
  await p().getByRole('menuitem', { name: /^Stop/ }).click()
  await shot('stop-dialog')
  await p().getByRole('button', { name: 'Stop and remove server' }).click()
  await until('no server left', () => hostState('h1').server === 'none', 60000, 1000).catch(
    async (e) => {
      n.says = (
        await p()
          .locator(
            '[role=dialog]:visible, [role=alertdialog]:visible, [role=alert]:visible, [data-sonner-toast]:visible'
          )
          .allInnerTexts()
      )
        .join(' | ')
        .slice(0, 500)
      throw e
    }
  )
  await sleep(8000)
  n.procs = names('h1')
  n.listening = listening('h1')
  n.files = slots('h1')
  n.bunDir = hx(
    'h1',
    'du -sh ~/.bun; ls -la --time-sort=yes ~/.bun/install/cache/@t@ 2>/dev/null | wc -l; for f in ~/.bun/install/cache/@t@/*; do stat -c "%y %s" $f | cut -c1-19,36-; grep -aoE "(//|from|require\\() ?[\\"a-zA-Z@./_-]{12,70}" $f | head -3; done',
    { ok: false }
  ).slice(0, 4000)
  n.agentEnv = hx('h1', 'sort ~/stub.jsonl.env | uniq -c', { ok: false })
  n.home = hx('h1', 'ls -A ~ ; du -sm ~/.orca ~/.orca-remote 2>/dev/null', { ok: false }).replace(
    /\n/g,
    ' '
  )
  n.piles = hx('h1', 'find ~ -name "*.pile" 2>/dev/null | wc -l', { ok: false })
  n.kept = hx('h1', 'cat ~/.bun/bin/keep 2>&1', { ok: false })
  must(!USERENV || n.kept === 'made-up', 'an existing ~/.bun was changed')
  must(n.piles === '0', `${n.piles} cache files`)
  n.crontab = hx('h1', 'crontab -l 2>&1; ls ~/.config/systemd/user 2>&1', { ok: false }).slice(
    0,
    200
  )
})
await step('remove the SSH host', async (n) => {
  await ui.clear()
  await ui.hostsPage()
  await ui
    .card('h1')
    .getByRole('button', { name: /More actions/ })
    .click()
  await p()
    .getByRole('menuitem', { name: /^Remove/ })
    .click()
  await p()
    .getByRole('dialog')
    .or(p().getByRole('alertdialog'))
    .getByRole('button', { name: 'Remove', exact: true })
    .click()
  await until('gone from the list', async () => !(await ui.targets()).some((t) => t.label === 'h1'))
  n.left = (await ui.targets()).map((t) => t.label)
  await sleep(3000)
  n.sshSessions = hx('h1', 'pgrep -fc "[s]shd: tester" || true', { ok: false })
  must(n.sshSessions === '0', 'still connected')
  await ui.clear()
  n.h2 = brief(hostState('h2'))
})
await quit()
release.close()
log('finished', results.filter((r) => r.ok).length, 'of', results.length)
await sleep(3000)
log(
  'left on the desktop',
  spawnSync(
    'bash',
    ['-c', "ps -eo pid,args | grep -i '[o]pt/Orca\\|[o]rca-runtime' | cut -c1-160"],
    { encoding: 'utf8' }
  ).stdout
)
process.exit(0)
