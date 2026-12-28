import { MOBILE_WEB_DEFAULT_SESSION_ROUTE } from './mobile-web-session-scenarios.mjs'

// Opt-in measurements on the compiled phone page. Only the fixture host is delayed.
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const output = (sample) => console.log(`[mobile-scroll] ${JSON.stringify(sample)}`)
const line = (n) => `Result ${String(n).padStart(4, '0')}   Review the build report`
const screen = (n) =>
  `\x1b[H${Array.from({ length: 24 }, (_, i) => `${line(n + i)}\x1b[K`).join('\r\n')}`

function conversation(agent) {
  return Array.from({ length: 160 }, (_, i) => {
    const n = i + 1
    const text = `Report ${n}. The preview build completed. Check the change list.`
    return {
      id: `row-${n}`,
      role: n % 2 ? 'user' : 'assistant',
      blocks: [{ type: 'text', text }],
      timestamp: 1704255000000 + n * 1000,
      source: 'transcript',
      transcriptOffset: n,
      ...(agent === 'claude' ? { transcriptOrder: n } : {})
    }
  })
}

function fixture(agent, local, rttMs) {
  let position = 240
  let terminal
  let seq = 0
  const rows = conversation(agent)
  const state = {
    opens: 0,
    reports: 0,
    batches: [],
    streams: [],
    pages: 0,
    pageBytes: 0,
    subscriptions: 0
  }
  const history = (end, limit) => {
    const start = Math.max(0, end - limit)
    return {
      messages: rows.slice(start, end),
      beforeOffset: rows[start]?.transcriptOffset ?? 0,
      hasMore: start > 0
    }
  }

  function wrapHost(host) {
    return {
      ...host,
      handleRequest(frame, respond, ...rest) {
        const { id, method, params } = frame
        const send = (result) =>
          respond({ id, ok: true, result, _meta: { runtimeId: 'mock-runtime' } })
        const delayed = (fn) => setTimeout(fn, rttMs)
        switch (method) {
          case 'terminal.subscribe': {
            const lease = params.capabilities?.mobileInputLeaseOnly
            state.streams.push(lease ? 'input' : 'full')
            terminal = lease ? undefined : (chunk) => send({ type: 'data', chunk, seq: ++seq })
            send({ type: 'subscribed', terminal: params.terminal })
            if (!lease) {
              const serialized = local
                ? Array.from({ length: 270 }, (_, i) => line(i)).join('\r\n')
                : `\x1b[?1049h\x1b[?1000h\x1b[?1006h\x1b[?25l${screen(position)}`
              send({ type: 'scrollback', serialized, cols: 52, rows: 24, seq: ++seq })
            }
            return
          }
          case 'terminal.updateViewport':
            send({ updated: true, applied: true })
            return
          case 'terminal.openInputSession':
            state.opens++
            delayed(() => send({ inputSessionId: `fixture-${id}` }))
            return
          case 'terminal.send': {
            const text = params.text ?? ''
            const wheel = [...text.matchAll(/\[<(64|65);\d+;\d+M/g)]
            state.reports += wheel.length
            if (wheel.length) {
              state.batches.push({
                id,
                count: wheel.length,
                up: wheel.filter((m) => m[1] === '64').length
              })
            }
            const target = terminal
            delayed(() => {
              if (wheel.length && target === terminal) {
                position += wheel.reduce((n, part) => n + (part[1] === '64' ? -1 : 1), 0)
                target?.(screen(position))
              }
              send({ send: { accepted: true, bytesWritten: text.length, handle: params.terminal } })
            })
            return
          }
          case 'nativeChat.subscribe': {
            state.subscriptions++
            const publish = (type) => send({ type, ...history(rows.length, params.limit ?? 40) })
            state.changeTail = (change) => {
              if (change === 'delete') {
                rows.splice(
                  rows.findIndex((row) => row.transcriptOffset === 144),
                  1
                )
              } else {
                rows.at(-1).blocks[0].text += ' Updated.'
              }
              publish('replacement')
            }
            delayed(() => publish('snapshot'))
            return
          }
          case 'nativeChat.readSession': {
            const end =
              params.beforeOffset == null
                ? rows.length
                : rows.filter((row) => row.transcriptOffset < params.beforeOffset).length
            const page = history(end, params.limit)
            state.pages++
            state.pageBytes += Buffer.byteLength(JSON.stringify(page))
            delayed(() => send(page))
            return
          }
          default:
            return host.handleRequest(
              frame,
              (reply) => {
                const data = reply.result
                if (
                  method === 'status.get' &&
                  data &&
                  !data.capabilities.includes('terminal.ordered-input.v1')
                ) {
                  data.capabilities.push('terminal.ordered-input.v1')
                }
                for (const tab of data?.tabs ?? []) {
                  if (!tab.agentStatus) {
                    continue
                  }
                  tab.viewMode = 'terminal'
                  tab.launchAgent = agent
                  tab.agentStatus.agentType = agent
                  if (agent === 'opencode') {
                    tab.title = 'OpenCode'
                    delete tab.agentStatus.providerSession?.transcriptPath
                  }
                }
                respond(reply)
              },
              ...rest
            )
        }
      }
    }
  }
  return { wrapHost, state }
}

async function measureTerminal(page, state, rttMs, local, agent) {
  const runs = [{ steps: 3 }, { steps: 24 }]
  if (!local) {
    runs.push({ steps: 16, reverse: true })
  }
  for (const { steps, reverse = false } of runs) {
    const before = state.reports
    const index = state.batches.length
    const timing = await page.evaluate(
      async ({ steps, reverse, rttMs }) => {
        const surface = document.querySelector('#terminal-surface')
        const rows = document.querySelector('.xterm-rows')
        const top = () => Number(rows.textContent.match(/Result\s+(\d{4})/)?.[1])
        const first = top()
        if (!Number.isFinite(first)) {
          throw new Error('Missing numbered terminal rows')
        }
        let last = first
        const times = []
        const observer = new MutationObserver(() => {
          if (top() !== last) {
            times.push(performance.now())
            last = top()
          }
        })
        observer.observe(rows, { childList: true, characterData: true, subtree: true })
        const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
        const wheel = (deltaY, deltaMode) =>
          surface.dispatchEvent(
            new WheelEvent('wheel', {
              bubbles: true,
              cancelable: true,
              deltaMode,
              deltaY,
              clientX: 160,
              clientY: 200
            })
          )
        // Timestamp dispatch on the gesture clock. A late redraw can belong to an earlier send.
        const bridge = globalThis.orcaBridge
        const post = bridge.postMessage
        const sends = []
        let correction
        if (reverse) {
          bridge.postMessage = (json) => {
            const at = performance.now()
            const frame = JSON.parse(json)
            if (frame.method === 'terminal.send') {
              sends.push({ id: frame.id, at })
            }
            return post(json)
          }
        }
        const start = performance.now()
        const paced = reverse ? steps - 4 : steps
        for (let i = 0; i < paced; i++) {
          if (i) {
            await pause(Math.max(0, start + (i * 1000) / 60 - performance.now()))
          }
          wheel(-1, 1)
        }
        if (reverse) {
          // A two-pixel correction should withdraw the queued part of this burst.
          await pause(48)
          for (let i = paced; i < steps; i++) {
            wheel(-1, 1)
          }
          correction = { at: performance.now(), index: sends.length }
          wheel(2, 0)
        }
        const released = performance.now()
        await pause(rttMs * 2 + 350)
        if (reverse) {
          bridge.postMessage = post
        }
        observer.disconnect()
        const gaps = times.slice(1).map((time, i) => time - times[i])
        return {
          sends,
          correction,
          movedRows: first - last,
          changes: times.length,
          firstMs: times.length ? Math.round(times[0] - start) : null,
          maxGapMs: gaps.length ? Math.round(Math.max(...gaps)) : null,
          lastAfterReleaseMs: times.length ? Math.round(times.at(-1) - released) : null
        }
      },
      { steps, reverse, rttMs }
    )
    const batches = state.batches.slice(index)
    const { sends, correction, ...changes } = timing
    if (correction) {
      const after = new Map(
        sends.slice(correction.index).map(({ id, at }) => [id, at - correction.at])
      )
      const late = batches.filter((batch) => batch.up > 0 && after.has(batch.id))
      changes.oldDirectionAfterCorrection = late.reduce((sum, batch) => sum + batch.up, 0)
      changes.lastOldDirectionMs = late.length ? Math.round(after.get(late.at(-1).id)) : null
      if (batches.some((batch) => !sends.some((send) => send.id === batch.id))) {
        throw new Error('Wheel dispatch missing from page trace')
      }
    }
    output({
      view: local ? 'local' : 'fullscreen',
      agent,
      rttMs,
      steps,
      reverse,
      batches: batches.length,
      largestBatch: Math.max(0, ...batches.map((batch) => batch.count)),
      ...changes,
      reports: state.reports - before,
      opens: state.opens
    })
  }
}

async function switchView(page, label) {
  const direct = page.getByRole('button', { name: label, exact: true }).first()
  if (await direct.isVisible()) {
    await direct.click()
    return 1
  }
  await page.getByRole('button', { name: 'More session actions' }).click()
  await page.getByText(label, { exact: true }).first().click()
  return 2
}

async function measureChat(page, agent, state, rttMs, change) {
  const reports = state.reports
  const before = state.subscriptions
  // Locator polling can add hundreds of milliseconds to a short interaction.
  const clock = await page.evaluateHandle(() => {
    const timing = { openMs: null }
    document.addEventListener(
      'click',
      () => {
        const start = performance.now()
        const observer = new MutationObserver(() => {
          if (document.body.textContent.includes('Report 160.')) {
            timing.openMs = Math.round(performance.now() - start)
            observer.disconnect()
          }
        })
        observer.observe(document.body, { childList: true, characterData: true, subtree: true })
      },
      { capture: true, once: true }
    )
    return timing
  })
  const taps = await switchView(page, 'Switch to chat')
  const last = page.getByText(/^Report 160\./).first()
  await last.waitFor()
  const openMs = await clock.evaluate((timing) => timing.openMs)
  await clock.dispose()
  const pages = state.pages
  const bytes = state.pageBytes
  const handle = await last.evaluateHandle((node) => {
    for (let el = node.parentElement; el; el = el.parentElement) {
      const style = getComputedStyle(el)
      if (
        style.flexDirection === 'column-reverse' &&
        ['auto', 'scroll'].includes(style.overflowY)
      ) {
        return el
      }
    }
    throw new Error('Could not find the loaded transcript')
  })
  const peek = await handle.evaluate(async (list) => {
    const top = list.scrollTop
    let firstScrollMs = null
    const start = performance.now()
    list.addEventListener(
      'scroll',
      () => {
        firstScrollMs = Math.round(performance.now() - start)
      },
      { once: true }
    )
    for (let i = 0; i < 16; i++) {
      list.scrollTop -= 18
      await new Promise((resolve) => setTimeout(resolve, 21))
    }
    return { movedPx: Math.round(top - list.scrollTop), firstScrollMs }
  })
  await wait(rttMs + 250)
  const peekPages = state.pages - pages
  const peekBytes = state.pageBytes - bytes
  const fast = await handle.evaluate(async (list) => {
    const start = performance.now()
    const distance = list.clientHeight * 5
    let last = start
    let planned = 0
    let moved = 0
    let blocked = 0
    while (planned < distance) {
      await new Promise((resolve) => requestAnimationFrame(resolve))
      const now = performance.now()
      const step = Math.min(distance - planned, (distance * (now - last)) / 1000)
      const top = list.scrollTop
      list.scrollTop -= step
      const actual = top - list.scrollTop
      if (actual < step - 3) {
        blocked += now - last
      }
      planned += step
      moved += actual
      last = now
    }
    return {
      fastTargetPx: distance,
      fastMovedPx: Math.round(moved),
      fastBlockedMs: Math.round(blocked)
    }
  })
  await wait(rttMs + 210)
  const fastPages = state.pages - pages - peekPages
  const anchor = {}
  if (change) {
    const target = page.getByText(/^Report 98\./).first()
    const y = () =>
      target.evaluateAll((nodes) =>
        nodes.length ? Math.round(nodes[0].getBoundingClientRect().y) : null
      )
    for (let i = 0; i < 48; i++) {
      const current = await y()
      if (current !== null && current >= 120 && current < 560) {
        break
      }
      await handle.evaluate((el, y) => {
        el.scrollTop += y === null ? -el.clientHeight * 0.45 : y - 230
      }, current)
      await wait(110)
    }
    await wait(rttMs + 210)
    anchor.change = change
    anchor.beforeY = await y()
    if (anchor.beforeY === null || anchor.beforeY < 0 || anchor.beforeY > 680) {
      throw new Error('Could not reach the reference row')
    }
    const pageCount = state.pages
    state.changeTail(change)
    await wait(2000 + rttMs * 2)
    anchor.afterY = await y()
    anchor.verificationReads = state.pages - pageCount
  }
  await handle.dispose()
  const returnTaps = await switchView(page, 'Switch to terminal')
  await page.waitForFunction(() =>
    document.querySelector('.xterm-rows')?.textContent.includes('Result ')
  )
  output({
    view: 'chat',
    agent,
    rttMs,
    taps,
    returnTaps,
    openMs,
    subscriptionsBeforeOpen: before,
    streams: state.streams,
    ...peek,
    peekPages,
    peekBytes,
    ...fast,
    fastPages,
    ...anchor,
    reports: state.reports - reports
  })
}

export function scrollBenchmarks(rttMs) {
  return [
    { mode: 'fullscreen-claude', terminal: 'claude' },
    { mode: 'fullscreen-opencode', terminal: 'opencode' },
    { mode: 'local' },
    { mode: 'claude', agent: 'claude' },
    { mode: 'opencode-edit', agent: 'opencode', change: 'edit' },
    { mode: 'opencode-delete', agent: 'opencode', change: 'delete' }
  ].map(({ mode, agent, terminal, change }) => {
    const local = mode === 'local'
    const { wrapHost, state } = fixture(agent ?? terminal ?? 'claude', local, rttMs)
    return {
      id: `scroll-${mode}`,
      initialRoute: MOBILE_WEB_DEFAULT_SESSION_ROUTE,
      domTerminal: true,
      initialStorage: { 'orca:defaultSessionView': 'terminal' },
      mockOptions: { nativeChat: { enabled: true, chatAgent: 'claude' } },
      wrapHost,
      async run({ page }) {
        await page.waitForFunction(() =>
          document.querySelector('.xterm-rows')?.textContent.includes('Result ')
        )
        await wait(rttMs + 250)
        return agent
          ? measureChat(page, agent, state, rttMs, change)
          : measureTerminal(page, state, rttMs, local, terminal)
      }
    }
  })
}
