// SCRATCH, CI only: rule SILENT. Same runner as HANG, with the window's questions one by one.
const LAST = 'start restart works'
const ROWS = {
  'S silent': { steps: ['prepare start open:2 freeze', 'start ask works', LAST], rounds: 3 },
  'S moved socket': {
    steps: [
      'prepare refused start open:2 socket freeze',
      'start ask works socket',
      `${LAST} socket`
    ],
    rounds: 3,
    moved: true
  },
  'A moved aside': {
    steps: [
      'prepare start open:1 chat',
      // Orca ignores a service younger than 10 s, so without the wait Restart never considers the moved one.
      'other start aside wait:11000 ask works aside',
      'gone other start open:1 aside freeze',
      'other start ask works aside'
    ],
    // The chat ends around the launch's look at the normal slot, so that slot gets free meanwhile.
    last: ['before', 'look', 'after'].map((when) => `gone other endchat:${when} start ended works`),
    rounds: 3,
    aside: true
  },
  'B beside an older one': {
    steps: [
      'prepare start open:2 freeze',
      'older: copy start open:1 shells',
      'start ask works older'
    ],
    rounds: 3,
    older: true
  },
  'Q recovers before the answer': {
    steps: ['prepare start open:2 freeze', 'start ask:thaw works', LAST],
    rounds: 3,
    late: true
  },
  'T2 recovers in a try': {
    steps: ['prepare start open:2 freeze', 'start ask:2000 works', LAST],
    rounds: 1,
    late: true
  },
  'T4 recovers in a try': {
    steps: ['prepare start open:2 freeze', 'start ask:4000 works', LAST],
    rounds: 1,
    late: true
  },
  'T6 recovers in the second try': {
    steps: ['prepare start open:2 freeze', 'start ask:6000 works', LAST],
    rounds: 3,
    late: true,
    bunOnly: true
  },
  'T8 recovers in the second try': {
    steps: ['prepare start open:2 freeze', 'start ask:8000 works', LAST],
    rounds: 3,
    late: true,
    bunOnly: true
  },
  'P another process': {
    steps: ['prepare start open:2 freeze', 'start ask:other works'],
    rounds: 3
  },
  'U unknown nonce': {
    steps: ['prepare start open:2 anonymous freeze', 'start ask works'],
    rounds: 1,
    asBase: true
  },
  'O frozen while open': {
    steps: ['prepare start open:2 freeze ask works', LAST],
    rounds: 1,
    asBase: true
  },
  'E healthy': { steps: ['prepare start open:2 ask works', LAST], rounds: 3, asBase: true }
}
/** RULE.txt SILENT 3: what must hold while a service with a chat lives at the address one version down. */
export function asideFaults(r, baseQuestions) {
  const wrong = []
  const checks = r.pick(r.all, 'aside')
  // Not `x.service`: the runner overwrites that with the current service.
  const host = r.pick(r.all, 'chat')[0]?.service
  const asks = r.pick(r.all, 'ask')
  const works = r.pick(r.all, 'works')
  const [ended] = r.pick(r.all, 'ended')
  if (checks.length !== 4 || asks.length !== 2 || works.length !== 3 || !ended) {
    wrong.push(`${checks.length} of 4 looks, ${asks.length} of 2 Restarts, ${works.length} of 3`)
  }
  if (!ended?.gone || !ended.looked || !ended.slots?.length || ended.running.length !== 1) {
    wrong.push(`UNANSWERED or not one service after the chat ended: ${JSON.stringify(ended)}`)
  }
  checks.forEach((x, i) => {
    const there = host > 0 && x.serviceAlive && x.record === host && x.helloPid === host
    if (!there || !x.chatAlive || !x.current || x.current === host) {
      wrong.push(
        `${i ? 'look' : 'UNANSWERED, it never moved aside'} ${i}: ${JSON.stringify({ ...x, hosts: undefined })}`
      )
    }
  })
  asks.forEach((ask, i) => {
    if (!ask.result.success) {
      wrong.push(`Restart ${i}: ${JSON.stringify(ask.result)}`)
    }
    if (ask.result.olderServiceKept || ask.questions.some((q) => q.olderServiceKept)) {
      wrong.push(`Restart ${i} calls the reachable service an unreachable older one`)
    }
    if (ask.endedAtMs === null) {
      wrong.push(`Restart ${i}: the service it was about is still there`)
    }
  })
  const [healthy, frozen] = asks.map((ask) => ask.questions.map((q) => q.kind).join(' '))
  if (baseQuestions !== undefined && asks[0]?.questions.length > baseQuestions) {
    wrong.push(`more questions than main: ${healthy}`)
  }
  if (frozen !== 'silent') {
    wrong.push(`frozen, questions: ${frozen}`)
  }
  if (asks[1]?.tookMs > 28_000) {
    wrong.push(`${asks[1].tookMs} ms`)
  }
  works.forEach((w, i) => {
    if (!w.terminal || w.running.length !== (i === 2 ? 1 : 2)) {
      wrong.push(`works ${i}: ${w.terminal}, ${w.running.length} services`)
    }
  })
  return wrong
}
/** RULE.txt SILENT 4: an older Orca's service, which holds a terminal and no chat, was adopted beside the frozen one. */
export function olderFaults(r) {
  const wrong = []
  const [older] = r.pick(r.all, 'older')
  const [ask] = r.pick(r.all, 'ask')
  const [works] = r.pick(r.all, 'works')
  const [opened] = r.pick(r.all, 'older-app opened')
  if (!ask || !works || !older) {
    return ['UNANSWERED, a step is missing']
  }
  const [first] = ask.questions
  if (!opened?.service || opened.service !== older.pid || !older.shells || !first.oldAlive) {
    wrong.push(
      `UNANSWERED, no frozen service beside an older one: ${JSON.stringify({ opened, older, first })}`
    )
  }
  if (
    !older.alive ||
    older.shellsAlive !== older.shells ||
    !older.shellPid ||
    older.shellNow !== older.shellPid ||
    older.shells < 3 ||
    !['orca-terminal-host', 'login'].every((n) => older.names.some((x) => x.endsWith(`/${n}`))) ||
    !older.names.some((x) => x.startsWith(`${older.shellPid} `) && !x.endsWith(' gone')) ||
    !older.reattached ||
    !older.terminal ||
    older.pid === works.service
  ) {
    wrong.push(`the older service or its terminal: ${JSON.stringify(older)}`)
  }
  const kinds = ask.questions.map((q) => q.kind).join(' ')
  if (kinds !== 'silent') {
    wrong.push(`frozen, questions: ${kinds}`)
  }
  if (ask.tookMs > 28_000) {
    wrong.push(`${ask.tookMs} ms`)
  }
  if (!ask.result.success) {
    wrong.push(`Restart: ${JSON.stringify(ask.result)}`)
  }
  if (ask.result.olderServiceKept || ask.questions.some((q) => q.olderServiceKept)) {
    wrong.push('Restart calls the reachable service an unreachable older one')
  }
  if (ask.endedAtMs === null || !works.beforeGone) {
    wrong.push('the frozen service is still there')
  }
  if (!works.terminal || works.running.length !== 2) {
    wrong.push(`works: ${works.terminal}, ${works.running.length} services`)
  }
  return wrong
}
export function silent({ one, say, verdict }) {
  for (const [name, row] of Object.entries(ROWS)) {
    const only = { 1: ['moved'], 2: ['aside'], 3: ['older'], 4: ['older', 'aside'] }[
      process.env.HANG_EXTRA
    ]
    if (only && !only.some((kind) => row[kind])) {
      continue
    }
    for (const runtime of row.bunOnly ? ['bun-jit'] : ['node', 'bun-jit']) {
      const seen = { base: [], fix: [] }
      for (const arm of ['base', 'fix']) {
        for (
          let round = 0;
          round <
          ((arm === 'fix' || row.asBase) && !(row.aside && process.env.HANG_EXTRA === '4')
            ? row.rounds
            : 1);
          round++
        ) {
          const r = one(
            arm,
            runtime,
            name,
            round,
            row.last ? [...row.steps, row.last[round]] : row.steps
          )
          if (!r) {
            continue
          }
          if (row.older) {
            const [ask] = r.pick(r.all, 'ask')
            const wrong = olderFaults(r)
            const what = `${ask?.questions.map((q) => q.kind).join(' ')}, ${ask?.tookMs} ms`
            say(`OLDER ${r.label}: ${what}, ${JSON.stringify(r.pick(r.all, 'older'))}`)
            if (arm === 'base') {
              say(`MAIN ${r.label}, recorded only: ${what}; ${wrong.join('; ') || 'nothing wrong'}`)
            } else {
              verdict(!wrong.length, r.label, wrong.join('; ') || what)
            }
            continue
          }
          if (row.aside) {
            const asks = r.pick(r.all, 'ask')
            seen[arm].push(asks[0]?.questions.length)
            const wrong = asideFaults(r, arm === 'fix' ? seen.base[0] : undefined)
            const what = asks
              .map(
                (a) =>
                  `${a.questions.map((q) => q.kind + (q.olderServiceKept ? '+older' : '')).join(' ')}${a.result.olderServiceKept ? ' -> older' : ''}, ${a.tookMs} ms`
              )
              .join(' / ')
            say(`ASIDE ${r.label}: ${JSON.stringify(r.pick(r.all, 'aside'))}`)
            say(
              `SLOT ${r.label}: ${JSON.stringify(r.pick(r.all, 'slot'))} starts ${r
                .pick(r.all, 'start')
                .map((x) => x.tookMs)
                .join('/')} ms, chat ended ${JSON.stringify(r.pick(r.all, 'ended'))}`
            )
            if (arm === 'base') {
              say(`MAIN ${r.label}, recorded only: ${what}; ${wrong.join('; ') || 'nothing wrong'}`)
            } else {
              verdict(!wrong.length, r.label, wrong.join('; ') || what)
            }
            continue
          }
          const ask = r.pick(r.all, 'ask')[0]
          const works = r.pick(r.all, 'works')
          const kinds = ask.questions.map((q) => q.kind).join(' ')
          const strikes = r
            .pick(r.all, 'event')
            .filter((e) => e.props?.action === 'auto_disabled')
            .map((e) => `${e.props.error_code}/${e.props.ended_by_restart ?? false}`)
          seen[arm].push({
            kinds,
            ms: ask.tookMs,
            success: ask.result.success,
            runtime: works.map((w) => w.runtime).join(),
            strikes: strikes.join()
          })
          say(
            `ASK ${r.label}: ${JSON.stringify({ ...ask, attempts: ask.attempts.slice(0, 4), strikes })}`
          )
          const wrong = []
          if (!ask.result.success) {
            wrong.push(`Restart: ${JSON.stringify(ask.result)}`)
          }
          works.forEach((w, i) => {
            if (!w.terminal) {
              wrong.push(`no terminal ${i}`)
            }
            if (w.running.length !== 1) {
              wrong.push(`${w.running.length} services (${i})`)
            }
          })
          if (!works.length) {
            wrong.push('no terminal check')
          }
          if (row.moved) {
            const at = r.pick(r.all, 'socket')
            if (at.length !== 3) {
              wrong.push(`${at.length} of 3 socket checks`)
            }
            at.forEach((x, i) => {
              if (!x.refused || !x.short || !x.exists || x.usualExists || !x.ownedByService) {
                wrong.push(`socket ${i}: ${JSON.stringify(x)}`)
              }
            })
            if (!works[0]?.beforeGone) {
              wrong.push('the old service is still there')
            }
          }
          if (arm === 'fix' && !row.asBase) {
            const [first, second] = ask.questions
            if (first.kind !== 'silent') {
              wrong.push(`first question ${first.kind}`)
            }
            if (name[0] === 'S') {
              const counted = runtime === 'bun-jit'
              if (second) {
                wrong.push(`a second question: ${kinds}`)
              }
              if (ask.tookMs > 20_000) {
                wrong.push(`${ask.tookMs} ms`)
              }
              if (strikes.join() !== (counted ? 'jit_daemon_hung/true' : '')) {
                wrong.push(`counted ${strikes}`)
              }
              if (works.some((w) => w.runtime !== 'node')) {
                wrong.push('not on Node')
              }
              if (
                ask.attempts.filter((a) => a.main && a.atMs < ask.endedAtMs).length !==
                (counted ? 2 : 1)
              ) {
                wrong.push('number of tries')
              }
            } else if (!second) {
              wrong.push('no second question')
            } else if (row.late) {
              if (
                !second.oldAlive ||
                second.shellsAlive !== first.shellsAlive ||
                !first.shellsAlive
              ) {
                wrong.push('something had ended before the second question')
              }
              if (strikes.length) {
                wrong.push(`counted ${strikes}`)
              }
              if (works.some((w) => w.runtime !== runtime)) {
                wrong.push(`runs on ${works.map((w) => w.runtime)}`)
              }
              if (name[0] === 'T' && !(ask.thawedAtMs < second.atMs)) {
                wrong.push('thawed too late, the row proves nothing')
              }
            } else if (!second.other || !second.otherAlive || second.kind === 'silent') {
              wrong.push('the other process was not left alone')
            }
          }
          if (row.moved && arm === 'base') {
            say(
              `MAIN ${r.label}, recorded only: ${kinds}, ${ask.tookMs} ms, ${wrong.join('; ') || 'nothing wrong'}`
            )
            continue
          }
          verdict(!wrong.length, r.label, wrong.join('; ') || `${kinds}, ${ask.tookMs} ms`)
        }
      }
      if (row.asBase) {
        const what = (l) =>
          [...new Set(l.map(({ ms: _ms, ...x }) => JSON.stringify(x)))].sort().join(' | ')
        const best = (l) => Math.min(...l.map((x) => x.ms))
        verdict(
          what(seen.base) === what(seen.fix) && seen.fix.length > 0,
          `${runtime} ${name}: same questions and outcome as before`,
          `${what(seen.base)} -> ${what(seen.fix)}`
        )
        verdict(
          best(seen.fix) - best(seen.base) <= 1500,
          `${runtime} ${name}: not slower than before`,
          `${best(seen.base)} -> ${best(seen.fix)} ms`
        )
      } else if (name[0] === 'S' && !row.moved) {
        verdict(
          seen.base[0]?.kinds === 'plain adopted' && seen.base[0].ms > 30_000,
          `${runtime} ${name}: the old way still shows the fault`,
          JSON.stringify(seen.base[0])
        )
      }
    }
  }
}
