/* Steps B1, B2, B4 and B5 of rule.txt for one arm. */
import fs from 'node:fs'
import * as d from './drive.mjs'
const { step, run, type, see, cells, same, must, sleep, log } = d,
  ARM = d.ARM
const EXPECT = [
  'plain text line',
  '  0  1  2  3  4  5  6  7  8  9 10 11 12 13 14 15',
  'c0 c1 c2 c3 c4 c5 c6 c7',
  '            |rgb',
  'bold ital under inv dim strike curly',
  'wide 日本語テキスト한국어 end',
  'emoji 😀👩‍💻🇯🇵❤️ end',
  'combine e\u0301a\u0308 Z\u0351 end',
  'tab     stop    end',
  'left      right',
  'overwriteABCDE',
  'erase-this',
  'insert-__xyz',
  'delete-xyz',
  '┌───┐ box',
  'A'.repeat(300),
  'link after',
  'ONE',
  'two',
  'three',
  'rest',
  'saveXYoved',
  ...Array.from({ length: 400 }, (_, i) => `row ${i} ${'='.repeat(i % 50)}`.trimEnd()),
  'fixture-end'
]
const text = (c) => {
  const o = []
  for (const [t, , w] of c.lines) {
    if (w) {
      o[o.length - 1] += t
    } else {
      o.push(t)
    }
  }
  return o
}
const checkFixture = (c) => {
  const t = text(c),
    at = t.indexOf(EXPECT[0])
  for (let i = 0; i < EXPECT.length; i++) {
    must(
      t[at + i] === EXPECT[i],
      `line ${i} is ${JSON.stringify(t[at + i])}, wanted ${JSON.stringify(EXPECT[i])}`
    )
  }
}
const T = {} // name -> tab index
const dumps = async (names) => {
  const o = {}
  for (const k of names) {
    await d.pick(T[k])
    await sleep(700)
    o[k] = await cells()
  }
  return o
}
const pids = d.pids
const tick = d.tick
const other = ARM === 'bun' ? 'node' : 'bun'

d.profile()
d.policy(ARM)
await step(
  'start on the right daemon',
  async (n) => {
    await d.start()
    await d.openProject()
    await d.term().waitFor({ timeout: 30000 })
    await sleep(2500)
    await d.clear()
    await run('export KEEP=one')
    n.daemon = d.wantArm(ARM)
  },
  { fatal: true }
)
d.wantArm(ARM)
await step('typing: every key arrives once, in order', async () => {
  const s = Array.from(
    { length: 6 },
    (_, i) => `The quick brown fox ${i} jumps over ~!@#%^&*()_+{}|:<>?`
  ).join('')
  await type(`cat > /tmp/typed <<'X'`)
  await type(s)
  await type('日本語 é 😀')
  await type('X')
  await run('true')
  must(fs.readFileSync('/tmp/typed', 'utf8') === `${s}\n日本語 é 😀\n`, 'typed text differs')
})
await step('fixture: text as expected', async (n) => {
  await d.newTerminal()
  T.fixture = (await d.tabs().count()) - 1
  await run('export KEEP=fix')
  await run(`clear; python3 ${d.HERE}/fixture.py`)
  const c = await cells()
  d.save('fixture-live', c)
  checkFixture(c)
  n.cols = c.cols
})
await step('images are drawn', async (n) => {
  await d.newTerminal()
  T.image = (await d.tabs().count()) - 1
  await run(`clear; python3 ${d.HERE}/image.py`)
  await sleep(1000)
  n.canvases = await d.app.page.evaluate(() =>
    [...document.querySelectorAll('.xterm canvas')]
      .filter((c) => c.checkVisibility())
      .map((c) => {
        const x = c.getContext('2d')?.getImageData(0, 0, c.width, c.height).data
        let k = 0
        for (let i = 3; x && i < x.length; i += 4) {
          if (x[i]) {
            k++
          }
        }
        return k
      })
  )
  await d.shot('image-live')
  T.canv = JSON.stringify(n.canvases)
  must(
    n.canvases.some((k) => k > 5000),
    'nothing painted'
  )
})
await step('full-screen program', async (n) => {
  await d.newTerminal()
  T.tui = (await d.tabs().count()) - 1
  await type(`python3 ${d.HERE}/tui.py`)
  await see(/keys=0/)
  await type('abc', false)
  await see(/keys=3/)
  const c = await cells()
  must(c.type === 'alternate', c.type)
  n.size = `${c.cols}x${c.rows}`
})
await step('counter', async () => {
  await d.newTerminal()
  T.counter = (await d.tabs().count()) - 1
  await type('for i in $(seq 1 1000000); do echo $i > /tmp/tick; echo tick $i; sleep 0.2; done')
  await see(/tick 5/)
})
await step('heavy output keeps its scrollback', async (n) => {
  await d.newTerminal()
  T.heavy = (await d.tabs().count()) - 1
  await run('clear; seq 1 300000', 60000)
  await sleep(1500)
  const c = await cells(),
    t = text(c)
  const nums = t.filter((l) => /^\d+$/.test(l)).map(Number)
  n.kept = nums.length
  must(nums.at(-1) === 300000, `last ${nums.at(-1)}`)
  for (let i = 1; i < nums.length; i++) {
    must(nums[i] === nums[i - 1] + 1, `hole after ${nums[i - 1]}`)
  }
})
await step('resize narrow and back', async (n) => {
  await d.pick(T.fixture)
  await d.app.page.setViewportSize({ width: 1000, height: 700 })
  await sleep(2000)
  const c = await cells()
  n.cols = c.cols
  checkFixture(c)
  await d.pick(T.tui)
  await sleep(1500)
  const s = await d.screen()
  n.tui = /size=\S+/.exec(s)?.[0]
  must(n.tui === `size=${(await cells()).cols}x${(await cells()).rows}`, 'program has another size')
  await d.app.page.setViewportSize({ width: 1600, height: 1000 })
  await sleep(2000)
  await d.pick(T.fixture)
  await sleep(1000)
  checkFixture(await cells())
  n.stty = await run('stty size > /tmp/stty').then(() =>
    fs.readFileSync('/tmp/stty', 'utf8').trim()
  )
  const z = await cells()
  must(n.stty === `${z.rows} ${z.cols}`, `shell has ${n.stty}`)
})
await step('25 terminals, each its own', async (n) => {
  T.many = await d.tabs().count()
  for (let i = T.many; i < 25; i++) {
    await d.newTerminal(500)
    await run(`export KEEP=t${i}; clear; seq -f "t${i} %g" 1 200`)
  }
  n.tabs = await d.tabs().count()
  must(n.tabs >= 25, `${n.tabs}`)
  for (let i = T.many; i < 25; i++) {
    await d.pick(i)
    const t = text(await cells())
    must(t.includes(`t${i} 1`) && t.includes(`t${i} 200`), `terminal ${i} shows ${t.slice(-3)}`)
    must((await run('true')).split(':')[1] === `t${i}`, 'other shell')
  }
})
const KEEP = ['fixture', 'image', 'tui', 'heavy']
const many = [T.many, T.many + 5, 24].filter((x) => x < 25)
many.forEach((i) => (T[`m${i}`] = i))
KEEP.push(...many.map((i) => `m${i}`))
async function reopen(n, label) {
  const before = await dumps(KEEP),
    sh0 = pids(),
    d0 = d.brief()
  await d.pick(T.counter)
  const t0 = tick()
  await d.quit()
  await sleep(4000)
  const t1 = tick()
  n.whileClosed = t1 - t0
  const mid = d.brief()
  await d.start()
  await d.openProject()
  await d.term().waitFor({ timeout: 30000 })
  await sleep(4000)
  await d.clear()
  n.daemon = [d0.daemon, mid.daemon, d.brief().daemon]
  n.shells = sh0.split(' ').length
  must(t1 > t0 + 10, `the counter made ${t1 - t0} steps while closed`)
  must(pids() === sh0, `shells ${sh0} / ${pids()}`)
  const count = await d.tabs().count()
  must(count === 25, `${count} tabs`)
  const after = await dumps(KEEP)
  d.save(`${label}-before`, before)
  d.save(`${label}-after`, after)
  n.diff = Object.fromEntries(KEEP.map((k) => [k, same(before[k], after[k])]).filter((x) => x[1]))
  checkFixture(after.fixture)
  await d.pick(T.image)
  await sleep(1500)
  await d.shot(`image-${label}`)
  await d.pick(T.tui)
  await type('de', false)
  await sleep(800)
  n.keys = /keys=\d+/.exec(await d.screen())?.[0]
  await d.pick(T.counter)
  const a = tick()
  await sleep(2000)
  must(tick() > a + 5, 'counter stopped')
  await see(new RegExp(`tick ${Math.floor(tick() / 10)}\\d`))
  await d.pick(T.fixture)
  must((await run('true')).split(':')[1] === 'fix', 'other shell')
  await run(`clear; python3 ${d.HERE}/fixture.py`)
  n.log = d.daemonLines()
  must(!Object.keys(n.diff).length, `contents differ: ${JSON.stringify(n.diff).slice(0, 700)}`)
}
await step('quit and reopen, terminals alive', (n) => reopen(n, 'reopen'))
await step(`switch to ${other} with live terminals`, async (n) => {
  d.policy(other)
  await reopen(n, 'switched')
})
await step('and back', async (n) => {
  d.policy(ARM)
  await reopen(n, 'back')
})
await step('kill -9 of the daemon', async (n) => {
  await d.pick(T.fixture)
  const sh0 = pids(),
    old = d.daemon().list[0]
  await d.pick(T.fixture)
  n.killed = `${old.kind}:${old.pid}`
  process.kill(old.pid, 'SIGKILL')
  const t = Date.now()
  await until2(
    'another daemon',
    () => {
      const l = d.daemon().list
      return l.length === 1 && l[0].pid !== old.pid && l[0]
    },
    n,
    'newDaemon',
    t
  ).catch((e) => (n.none = e.message.slice(0, 80)))
  await sleep(6000)
  await d.shot('killed-fixture')
  n.seen = (await d.screen()).trim().split('\n').slice(-6)
  n.notices = await d.app.page
    .locator('[data-sonner-toast]:visible, [role=alert]:visible, [role=status]:visible')
    .allInnerTexts()
    .then((x) => x.filter(Boolean).slice(0, 5))
  n.shellsBefore = sh0.trim().split(' ').length
  const now = pids().trim().split(' ')
  n.shellsKept = sh0
    .trim()
    .split(' ')
    .filter((x) => now.includes(x)).length
  n.markers = d.markers()
  n.log = d.daemonLines()
  n.usable = {}
  for (const k of ['fixture', 'heavy', 'm24']) {
    if (T[k] === undefined) {
      continue
    }
    await d.pick(T[k])
    await sleep(1000)
    n.usable[k] = await run('true', 15000).catch((e) => e.message.slice(0, 120))
  }
  await d.pick(T.fixture)
  const c = await cells().catch(() => null)
  n.fixtureKept = c ? text(c).includes(`row 399 ${'='.repeat(49)}`) : null
  await d.pick(T.tui)
  await sleep(800)
  await type('f', false).catch(() => {})
  await sleep(800)
  n.tui = (await d.screen()).trim().split('\n').at(-1)
  await d.newTerminal(3000)
  n.fresh = await run('echo ok', 20000).catch((e) => e.message.slice(0, 120))
  n.end = d.daemon().list
  n.tickMoving = await (async () => {
    const a = tick()
    await sleep(1500)
    return tick() > a
  })()
  must(/^\d+:/.test(n.fresh), 'no usable new terminal')
})
async function until2(what, f, n, key, t) {
  const v = await d.until(what, f, 40000, 100)
  n[key] = { ...v, afterMs: Date.now() - t }
}
await step('quit, reopen after the kill', async (n) => {
  await d.quit()
  await d.start()
  await d.openProject()
  await sleep(5000)
  n.daemon = d.daemon().list
  n.markers = d.markers()
  n.log = d.daemonLines()
  await d.newTerminal(3000)
  n.fresh = await run('echo ok')
})
log(d.brief())
await d.quit()
process.exit(0)
