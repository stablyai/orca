// node judge.mjs rows.json...: applies RULE.md to each setup's rows.
import * as fs from 'node:fs'
import { basename, dirname } from 'node:path'
const q = (a, p) =>
    a.slice().sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))],
  at = (v, n) => Number(v.steps?.find((s) => s.endsWith(` ${n}`))?.split(' ')[0])
let bad = 0
const PLAN = {
  before: 20,
  claimed: 20,
  adopted: 20,
  resumed: 20,
  throws: 20,
  app: 20,
  'hold-die': 20,
  'hold-go': 20
}
for (const f of process.argv.slice(2)) {
  const all = JSON.parse(fs.readFileSync(f, 'utf8')),
    X = all.some((v) => v.name?.startsWith('x-')) ? 'x-' : '',
    rows = all.map((v) => (X && v.name?.startsWith(X) ? { ...v, name: v.name.slice(2) } : v)),
    fail = (v, why) => {
      bad++
      console.log(`  FAIL ${v.name} ${v.rep} ${v.from}: ${why}`)
    }
  console.log(
    `== ${basename(dirname(f))}: ${rows.length} runs${X && ', updates that change the protocol'}`
  )
  const broken = rows.filter((v) => v.bad)
  for (const v of broken) {
    fail(v, `run broken: ${String(v.bad).slice(0, 200)}`)
  }
  for (const [name, n] of Object.entries(PLAN)) {
    const good = rows.filter((v) => v.name === name && v.from === 'fix' && !v.bad)
    if (good.length < n) {
      bad++
      console.log(`  FAIL ${name}: ${good.length} runs of ${n}`)
    }
    for (const v of good) {
      const go = name === 'hold-go',
        is = (ok, why) => ok || fail(v, why),
        s = v.seen?.[0],
        alive = (x) => ['a', 'b', 'c'].every((k) => x?.includes(k))
      is(v.did, 'the step was not reached')
      if (!v.did) {
        continue
      }
      is(
        alive(v.shells) && alive(v.at75) && alive(v.next?.shells),
        `shells ${v.shells} / 75 s ${v.at75} / next start ${v.next?.shells}`
      )
      is(
        s?.b === true && s?.c === true && s?.fresh === 'yes',
        `first look: b ${s?.b}, c ${s?.c}, new ${s?.fresh} ${s?.error ?? ''}`
      )
      is(
        v.lines && v.lines.first === 1 && v.lines.repeated === 0,
        `lines ${JSON.stringify(v.lines)}`
      )
      is(
        v.stream &&
          v.stream.lines > 0 &&
          !v.stream.twice &&
          (v.stream.terminals ?? 1) === 1 &&
          (name === 'resumed' || !v.stream.missing),
        `host's bytes ${JSON.stringify(v.stream)}`
      )
      if (name !== 'resumed') {
        is(v.lines?.missing === 0, `lines missing ${v.lines?.missing}`)
      }
      is(
        !v.shells.includes('d') && !v.listed?.includes('d'),
        'the shell that ended by itself is still there'
      )
      if (!go) {
        is(
          v.window?.resize && !v.window.resize.error && String(v.size) === '33,101',
          `size ${v.size}`
        )
        is(
          v.window?.kill &&
            !v.window.kill.error &&
            !v.shells.includes('e') &&
            !v.listed?.includes('e'),
          'the closed shell is still there'
        )
      }
      if (go) {
        is(v.server === 'new' && !v.old, 'the new daemon did not go on alone')
      } else if (name !== 'app') {
        is(v.server === 'old' && v.old, 'the old daemon does not serve')
        is(v.owner[0] === v.owner[1], `recorded owner changed to ${v.owner[1]}`)
      }
      is(
        v.next?.seen?.b === true && v.next.seen.c === true && v.next.seen.fresh === 'yes',
        'next start: terminals do not answer'
      )
      if (!X && !go && name !== 'app') {
        is(v.next?.server === 'new' && v.next.tookOver === 1, 'next start: no takeover')
      }
    }
    const miss = good.map((v) => v.lines?.missing ?? 0)
    console.log(
      `  ${name}: ${good.length} runs, first look after ${q(
        good.map((v) => v.firstLookAfter),
        0.5
      )} ms median, ${Math.max(...good.map((v) => v.firstLookAfter))} most; lines missing ${q(miss, 0.5)} median, ${Math.max(...miss)} most`
    )
  }
  for (const name of ['claimed', 'throws', 'hold-go']) {
    for (const to of X ? ['mainp', 'fixp'] : ['main2', 'fix2']) {
      const c = rows.filter((v) => v.name === name && v.from === 'main' && v.to === to)
      console.log(
        `  control ${name} main->${to}: ${c.length} runs, old terminals answer in ${c.filter((v) => v.seen?.at(-1)?.b === true).length}, size kept in ${c.filter((v) => String(v.size) === '33,101').length}, closed shell gone in ${c.filter((v) => !v.shells?.includes('e')).length}`
      )
      if (name !== 'hold-go' && c.some((v) => v.seen?.at(-1)?.b === true)) {
        bad++
        console.log('  FAIL the control did not show the fault')
      }
    }
  }
  {
    const c = rows.filter(
        (v) => v.from === 'fix' && v.did && !v.bad && PLAN[v.name] && v.name !== 'hold-go'
      ),
      n = (ok) => `${c.filter(ok).length} of ${c.length}`
    console.log(
      `  resized in the window: ${n((v) => String(v.size) === '33,101')} have the new size`
    )
    console.log(
      `  closed in the window: ${n((v) => !v.shells.includes('e') && !v.listed?.includes('e'))} are gone`
    )
    console.log(
      `  ended by itself in the window: ${n((v) => !v.shells.includes('d') && !v.listed?.includes('d'))} are gone`
    )
  }
  for (const from of ['main', 'fix']) {
    const c = rows.filter((v) => v.from === from && v.stream),
      n = (ok) => c.filter(ok).length
    console.log(
      `  lines twice, ${from}: ${c.length} runs, in the text shown ${n((v) => v.lines?.repeated || v.next?.lines?.repeated)}, in what the host sent ${n((v) => v.stream.twice)}`
    )
  }
  const whole = (w) => rows.filter((v) => v.name === 'whole' && v.from === w && !v.bad)
  for (const w of ['main', 'fix']) {
    const r = whole(w)
    if (r.length < 50) {
      bad++
      console.log(`  FAIL whole ${w}: ${r.length} of 50`)
    }
    for (const v of r) {
      if (
        v.server !== 'new' ||
        v.old ||
        v.shells !== 'abcde' ||
        v.lines?.missing ||
        v.lines?.repeated ||
        v.seen?.[0]?.b !== true
      ) {
        fail(v, `not whole: ${v.server} ${v.shells} ${JSON.stringify(v.lines)}`)
      }
    }
  }
  for (const [what, n] of [
    ['output held', '4 resumed'],
    X ? ['old one leaves', 'old: retires'] : ['moved in', '7 moved in']
  ]) {
    const m = whole('main').map((v) => at(v, n)),
      x = whole('fix').map((v) => at(v, n)),
      d = []
    for (const a of m) {
      for (const b of x) {
        d.push(b - a)
      }
    }
    d.sort((a, b) => a - b)
    const N = m.length,
      M = x.length,
      k = Math.max(0, Math.floor((N * M) / 2 - 1.96 * Math.sqrt((N * M * (N + M + 1)) / 12))),
      limit = Math.max(5, 0.1 * q(m, 0.5)),
      hi = d[d.length - 1 - k]
    console.log(
      `  whole, ${what}: main ${q(m, 0.5).toFixed(1)} ms (90 % under ${q(m, 0.9).toFixed(1)}), fix ${q(x, 0.5).toFixed(1)} (${q(x, 0.9).toFixed(1)}); difference ${d[Math.floor(d.length / 2)].toFixed(1)} ms, between ${d[k].toFixed(1)} and ${hi.toFixed(1)}; limit ${limit.toFixed(1)}`
    )
    if (!(hi <= limit)) {
      bad++
      console.log('  FAIL pause')
    }
  }
}
console.log(bad ? `NOT PASSED: ${bad}` : 'PASSED')
process.exit(bad ? 1 : 0)
