// LAB ONLY. judge.mjs <inputs expected per machine> <machines> <files…>: RULE.md applied to all machines of one system.
import { readFileSync } from 'node:fs'
const [inputs, machines, ...files] = process.argv.slice(2)
const rows = files.flatMap((f) =>
  readFileSync(f, 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l))
)
const FRAME = 16.7
const at = (list, p) => [...list].sort((a, b) => a - b)[Math.max(Math.ceil(p * list.length) - 1, 0)]
const three = (list) => [0.5, 0.95, 1].map((p) => at(list, p).toFixed(1)).join(' / ')
const sum = (list) => list.reduce((a, b) => a + b, 0)
const over = (list, limit) => list.filter((v) => v > limit)
let failed = false
const verdict = (ok, text) => {
  failed ||= !ok
  console.log(ok ? 'PASS' : 'FAIL', text)
}
/** Within the limit, or no worse than the machine makes a plain wait. */
const holds = (mine, waits, limit) =>
  over(mine, limit).length === 0 ||
  (over(waits, limit).length >= over(mine, limit).length && Math.max(...waits) >= Math.max(...mine))
/** Chance of at least `a` of the a + b long ones among mine, if both are alike (n each). */
const chance = (a, b, n) => {
  let p = 0
  for (let k = a; k <= Math.min(a + b, n); k++) {
    let log = 0
    for (let i = 0; i < k; i++) {
      log += Math.log((n - i) / (k - i))
    }
    for (let i = 0; i < a + b - k; i++) {
      log += Math.log((n - i) / (a + b - k - i))
    }
    for (let i = 0; i < a + b; i++) {
      log -= Math.log((2 * n - i) / (a + b - i))
    }
    p += Math.exp(log)
  }
  return p
}
const holdsLoaded = (mine, waits, limit) => {
  const [a, b] = [over(mine, limit).length, over(waits, limit).length]
  return (
    a === 0 || (chance(a, b, mine.length) >= 0.05 && Math.max(...mine) <= 1.5 * Math.max(...waits))
  )
}
const bad = rows.filter(
  (r) => r.error || r.takes?.length !== 20 || (r.variant !== 'main' && r.checks?.length !== 20)
)
const expected = +inputs * +machines * 2 * 4 * 5
verdict(
  bad.length === 0 && rows.length === expected,
  `complete: ${rows.length - bad.length} of ${expected}`
)
const good = rows.filter((r) => !bad.includes(r))
for (const engine of ['node', 'bun']) {
  const of = (variant, load) =>
    good.filter((r) => r.engine === engine && r.variant === variant && r.load === load)
  const checks = (variant, load) => of(variant, load).flatMap((r) => r.checks.map((c) => c.ms))
  const takes = (variant, load) => of(variant, load).flatMap((r) => r.takes)
  console.log(`\n${engine}: median / 95th / highest in ms`)
  for (const load of ['calm', 'loaded']) {
    const [mine, waits] = [checks('pr', load), checks('pause', load)]
    console.log(
      `  ${load}: check ${three(mine)}; 4 ms wait ${three(waits)}; whole take pr ${three(takes('pr', load))}, main ${three(takes('main', load))}`
    )
    console.log(
      `  ${load}: over a frame: check ${over(mine, FRAME).length}, wait ${over(waits, FRAME).length} of ${mine.length}; whole take pr ${over(takes('pr', load), FRAME).length}, main ${over(takes('main', load), FRAME).length}`
    )
    verdict(
      (load === 'calm' ? holds : holdsLoaded)(mine, waits, FRAME),
      `1 ${engine} ${load}: no check over ${FRAME} ms beyond the machine's own pauses`
    )
    const lost = of('pr', load).filter((r) => r.checks.every((c) => !c.trimmed))
    const sums = lost.map((r) => sum(r.checks.map((c) => c.ms))),
      waitSums = of('pause', load).map((r) => sum(r.checks.map((c) => c.ms)))
    const text = `2 ${engine} ${load}: 20 checks without trimming ${three(sums)} (20 waits ${three(waitSums)})`
    if (load === 'calm') {
      verdict(holds(sums, waitSums, 100), text)
    } else {
      console.log('  ', text)
    }
  }
  for (const budget of [4, 5, 6, 8, 12]) {
    const can = of('free', 'calm')
      .filter((r) => r.checks.some((c) => c.trimmed))
      .flatMap((r) => r.checks.map((c) => c.ms))
    console.log(
      `  a budget of ${budget} ms would fit ${((100 * can.filter((ms) => ms <= budget).length) / can.length).toFixed(0)}% of ${can.length} checks that can trim`
    )
  }
  const [mine, main] = [takes('pr', 'calm'), takes('main', 'calm')]
  verdict(
    [0.5, 0.95].every((p) => at(mine, p) - at(main, p) <= 5),
    `3 ${engine}: whole take ${three(mine)}, main ${three(main)}`
  )
  const checksOf = (input, load) =>
    of('free', load)
      .filter((r) => r.input === input)
      .flatMap((r) => r.checks.map((c) => c.ms))
  for (const input of [...new Set(good.map((r) => r.input))].sort()) {
    const cells = ['calm', 'loaded'].map((load) => {
      const list = of('pr', load)
        .filter((r) => r.input === input)
        .flatMap((r) => r.checks)
      return `${load} ${three(list.map((c) => c.ms))}, trimmed ${list.filter((c) => c.trimmed).length} of ${list.length}, free ${three(checksOf(input, load))}`
    })
    console.log(`  ${input.padEnd(20)} ${cells.join(' | ')}`)
  }
}
console.log(failed ? '\nFAILED' : '\nPASSED')
process.exitCode = failed ? 1 : 0
