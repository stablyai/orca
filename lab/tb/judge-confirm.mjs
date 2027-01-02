// DEATHS=5 PAIRS=10 node judge-confirm.mjs rows.json...: applies CONFIRM.md. The mode is read from the names.
import * as fs from 'node:fs'
const N = Number(process.env.DEATHS ?? 5),
  PAIRS = Number(process.env.PAIRS ?? 10),
  STOPS = ['before', 'claimed', 'adopted', 'resumed', 'throws', 'app', 'hold-die', 'hold-go'],
  MODES = { 'c-': 'chat', 'x-': 'cross', 'r-': 'released' },
  OLD = ['a', 'b', 'c'],
  q = (a, p) => a.toSorted((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))]
let bad = 0
/** Old terminals that stand in more than one daemon at any look, or chats that do. */
const doubled = (v, ids = OLD) =>
  [...(v.seen ?? []), v.next?.seen].filter(Boolean).flatMap((s) => {
    const all = s.places ?? []
    return [
      ...ids.filter((k) => all.filter((p) => p.alive.includes(k)).length > 1),
      ...(all.filter((p) => p.chats).length > 1 ? ['chat'] : [])
    ]
  })
const once = (s, ids) =>
  ids.every((k) => (s?.places ?? []).filter((p) => p.alive.includes(k)).length === 1)
for (const f of process.argv.slice(2)) {
  const all = JSON.parse(fs.readFileSync(f, 'utf8')),
    pre = all.map((v) => /^[cxr]-/.exec(v.name ?? '')?.[0]).find(Boolean) ?? '',
    mode = MODES[pre] ?? 'same',
    rows = all.map((v) => ({ ...v, name: (v.name ?? '').slice(pre.length) })),
    stops = mode === 'chat' ? ['starts', ...STOPS] : STOPS
  const fail = (v, why) => {
    bad++
    console.log(`  FAIL ${v.name} ${v.rep} ${v.from}->${v.to}: ${why}`)
  }
  console.log(`== ${mode}: ${rows.length} runs`)
  for (const v of rows) {
    if (v.bad || v.failed === undefined ? v.bad : mode !== 'released' && v.from !== 'main') {
      fail(v, `run broken: ${String(v.bad ?? v.failed).slice(0, 200)}`)
    }
    const d = doubled(v)
    if (d.length) {
      fail(v, `in two places: ${d}`)
    }
  }
  const whole = (v) => {
    if (
      v.server !== 'new' ||
      (mode !== 'chat' && v.old) ||
      v.shells !== 'abcde' ||
      v.lines?.missing ||
      v.lines?.repeated ||
      v.seen?.at(-1)?.b !== true ||
      !once(v.seen?.at(-1), ['a', 'b', 'c', 'd', 'e']) ||
      (mode === 'chat' && v.chat !== true)
    ) {
      fail(
        v,
        `not whole: ${v.server} old ${v.old} ${v.shells} ${JSON.stringify(v.lines)} chat ${v.chat}`
      )
    }
  }
  const stop = (v) => {
    const is = (ok, why) => ok || fail(v, why),
      go = v.name === 'hold-go',
      s = v.seen?.[0],
      alive = (x) => OLD.every((k) => x?.includes(k))
    is(
      alive(v.shells) && alive(v.at75) && alive(v.next?.shells),
      `shells ${v.shells} / 75 s ${v.at75} / next start ${v.next?.shells}`
    )
    is(
      s?.b === true && s?.c === true && s?.fresh === 'yes',
      `first look: b ${s?.b}, c ${s?.c}, new ${s?.fresh} ${s?.error ?? ''}`
    )
    is(once(s, OLD) && once(v.next?.seen, OLD), 'an old terminal is not in exactly one daemon')
    is(v.lines?.first === 1 && !v.lines.repeated, `lines ${JSON.stringify(v.lines)}`)
    is(
      v.stream?.lines > 0 &&
        !v.stream.twice &&
        v.stream.terminals === 1 &&
        (v.name === 'resumed' || (!v.stream.missing && !v.lines?.missing)),
      `lost or doubled: shown ${JSON.stringify(v.lines)}, host ${JSON.stringify(v.stream)}`
    )
    is(
      !v.shells?.includes('d') && !v.listed?.includes('d'),
      'd, which ended by itself, is still there'
    )
    if (!go) {
      is(!v.window?.resize?.error && String(v.size) === '33,101', `size ${v.size}`)
      is(
        !v.window?.kill?.error && !v.shells?.includes('e') && !v.listed?.includes('e'),
        'the closed shell is still there'
      )
      is(
        !v.window?.kill?.already ||
          (v.name === 'app' && v.log.some((l) => /"session-killed","sessionId":"e"/.test(l))),
        'the closed shell was gone before anyone closed it'
      )
    }
    if (mode === 'chat') {
      is(
        v.chat === true && v.next?.chat === true,
        `chat ${v.chat}, after the next start ${v.next?.chat}`
      )
    }
    if (go) {
      is(v.server === 'new' && (mode === 'chat' || !v.old), 'the new daemon did not go on alone')
    } else if (!['app', 'starts'].includes(v.name)) {
      is(v.server === 'old' && v.old, 'the old daemon does not serve')
      is(v.owner[0] === v.owner[1], `recorded owner changed to ${v.owner[1]}`)
    }
    is(
      v.next?.seen?.b === true && v.next.seen.c === true && v.next.seen.fresh === 'yes',
      'next start: terminals do not answer'
    )
    if (mode === 'same' && !go && v.name !== 'app') {
      is(v.next?.server === 'new' && v.next.tookOver === 1, 'next start: no takeover')
    }
  }
  const sides =
    mode === 'released'
      ? [(v) => v.to === 'fix', (v) => v.to === 'main']
      : [(v) => v.from === 'fix', (v) => v.from === 'main']
  for (const [i, side] of sides.entries()) {
    const w = rows.filter((v) => v.name === 'whole' && side(v) && !v.bad),
      who = ['fix', 'main'][i],
      held = w.map((v) => {
        const t = (n) => Number(v.steps.find((x) => x.endsWith(` ${n}`))?.split(' ')[0])
        return t('4 resumed') - t('old: asks the host to fence')
      })
    w.forEach(whole)
    if (w.length < PAIRS) {
      bad++
      console.log(`  FAIL whole ${who}: ${w.length} of ${PAIRS}`)
    }
    console.log(
      `  whole ${who}: ${w.length}; output held ${q(held, 0.5)?.toFixed(1)} ms median, ${Math.max(...held).toFixed(1)} most (shown, not judged)`
    )
  }
  for (const name of stops) {
    const of = (side) => rows.filter((v) => v.name === name && side(v) && !v.bad),
      [x, m] = sides.map(of),
      want = [N, mode === 'released' ? N : Math.min(2, N)],
      ok = (a) => a.filter((v) => v.seen?.at(-1)?.b === true && v.seen.at(-1).c === true).length
    for (const [i, a] of [x, m].entries()) {
      const reached = a.filter((v) => v.did).length
      if (reached < want[i]) {
        bad++
        console.log(`  FAIL ${name} ${['fix', 'main'][i]}: ${reached} reached of ${want[i]}`)
      }
    }
    const miss = x.map((v) => v.lines?.missing ?? 0)
    console.log(
      `  ${name}: old terminals answer: fix ${ok(x)}/${x.length}, main ${ok(m)}/${m.length}; lines lost on the fix ${miss.reduce((a, b) => a + b, 0)}, ${Math.max(0, ...miss)} most; served by the old one ${x.filter((v) => v.server === 'old').length}`
    )
    if (mode !== 'released') {
      x.forEach(stop)
      if (['claimed', 'throws'].includes(name) && ok(m)) {
        bad++
        console.log('  FAIL the control did not show the fault')
      }
      continue
    }
    // The released daemon has no fix: where it kept its terminals it must still, elsewhere no worse than main.
    if (['before', 'hold-go'].includes(name)) {
      x.forEach(stop)
    } else if (ok(x) < ok(m)) {
      bad++
      console.log('  FAIL worse than main')
    }
    for (const v of x) {
      if (v.seen?.at(-1)?.fresh !== 'yes' || v.next?.seen?.fresh !== 'yes') {
        fail(v, 'no new terminal opens')
      }
    }
  }
}
console.log(bad ? `NOT PASSED: ${bad}` : 'PASSED')
process.exit(bad ? 1 : 0)
