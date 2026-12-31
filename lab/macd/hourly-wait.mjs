// SCRATCH, CI only: RULE.txt WAIT, two hourlies in turn.
import { spawn } from 'node:child_process'
import { openSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { chat, installBefore, installNew, serveOn } from './hourly-app.mjs'
import * as m from './mac-app.mjs'

const { UD, say, verdict, until, alive, terms, file, got } = m
const NEW = process.env.NEW
const EARLIER = '1.4.330-hourly.202612311701'
const median = (list) => list.toSorted((a, b) => a - b)[Math.floor(list.length / 2)]
const at = (iso) => Date.parse(iso)

/** What the app has running every 0.2 s, to name the step it waits for. */
function watchChildren(name) {
  rmSync(file(name), { force: true })
  const out = openSync(file(name), 'a')
  const loop =
    'while :; do t=$(date +%s); /bin/ps axww -o ppid=,comm=,args= | grep -E "codesign|ditto|/bin/cp|spctl|launchctl|lsregister|lsof" | grep -v grep | cut -c1-160 | sed "s/^/$t /"; sleep 0.2; done'
  return spawn('/bin/bash', ['-c', loop], { stdio: ['ignore', out, 'ignore'] })
}

function stepsSeen(name, from) {
  const seen = new Map()
  for (const line of got(name).split('\n').filter(Boolean)) {
    const [, time, what] = /^(\d+)\s+\d+\s+(.*)$/.exec(line) ?? []
    const key = what?.replace(/[0-9a-f]{40}|\d{3,}/g, '#').slice(0, 110)
    const second = Number(time) - Math.floor(from / 1000)
    seen.set(key, [seen.get(key)?.[0] ?? second, second])
  }
  return [...seen].map(([key, [first, last]]) => `${first}-${last} s ${key}`)
}

async function oneWait(version, round) {
  installBefore()
  const old = await serveOn('bun', ['t1'])
  const agent = await chat(old.pid)
  await m.quit()
  installNew(version)
  const steps = `steps-${round}-${version}`
  const watcher = watchChildren(steps)
  const launchedAt = Date.now()
  await m.open()
  const answeredAt = Date.now()
  const codes = []
  const { pid, handle } = terms.t1
  rmSync(file('typed'), { force: true })
  const works = await until(
    async () => {
      const list = m.cli(['terminal', 'list', '--json'])
      const hit = (list.result?.terminals ?? []).find(
        (x) => x.title === 't1' || x.handle === handle
      )
      const sent = m.cli([
        'terminal',
        'send',
        '--terminal',
        hit?.handle ?? handle,
        '--text',
        `echo $$ > ${file('typed')}`,
        '--enter',
        '--json'
      ])
      if (!sent.ok) {
        codes.push(sent.error?.code ?? 'no answer')
        return false
      }
      return until(() => got('typed'), 1000, 50)
    },
    90_000,
    100
  )
  const workedAt = Date.now()
  watcher.kill()
  const log = readFileSync(join(UD, 'logs', 'daemon.log'), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l))
  const freed = log.findLast((e) => e.event === 'handover-endpoint-rebound')?.ts
  const started = log.findLast((e) => e.event === 'startup')?.ts
  const result = {
    version,
    round,
    waitMs: workedAt - answeredAt,
    fromLaunchMs: workedAt - launchedAt,
    unavailable: codes.filter((c) => c === 'runtime_unavailable').length,
    codes,
    addressFreedMs: freed ? at(freed) - launchedAt : null,
    serviceStartedMs: started ? at(started) - launchedAt : null
  }
  say(`WAIT ${JSON.stringify(result)}`)
  say(`WAIT steps ${JSON.stringify(stepsSeen(steps, launchedAt))}`)
  verdict(
    works && Number(got('typed')) === pid && freed && alive(old.pid) && alive(agent),
    `UNANSWERED unless true: round ${round} of ${version}, same shell, moved aside with its chat`,
    `${got('typed')} was ${pid}, freed ${freed}`
  )
  await m.quit()
  await m.stopEverything()
  return result
}

export async function wait() {
  const results = []
  for (const [round, order] of ['ab', 'ba', 'ab', 'ba', 'ab'].entries()) {
    for (const x of order) {
      results.push(await oneWait(x === 'a' ? EARLIER : NEW, round))
    }
  }
  const of = (version, key) => results.filter((r) => r.version === version).map((r) => r[key])
  const sum = (version) => of(version, 'unavailable').reduce((a, b) => a + b, 0)
  for (const key of ['waitMs', 'fromLaunchMs', 'addressFreedMs', 'serviceStartedMs']) {
    say(
      `WAIT ${key}: 17:01 ${of(EARLIER, key).join(' ')}, median ${median(of(EARLIER, key))}; 18:01 ${of(NEW, key).join(' ')}, median ${median(of(NEW, key))}`
    )
  }
  const difference = median(of(NEW, 'waitMs')) - median(of(EARLIER, 'waitMs'))
  verdict(
    difference <= 2000,
    'the 18:01 median is at most 2 s above the 17:01 median',
    `${difference} ms`
  )
  verdict(
    !(sum(NEW) > 0 && sum(EARLIER) === 0),
    'runtime_unavailable does not come from 18:01 only',
    `17:01 ${of(EARLIER, 'unavailable').join(' ')}, 18:01 ${of(NEW, 'unavailable').join(' ')}`
  )
}
