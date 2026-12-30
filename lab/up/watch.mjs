// LAB ONLY. Times of a reopening after a takeover, seen from outside the unchanged build. All in epoch ms, one clock per machine.

/** In the app, before its window: how long each request to the service and each pane's data took. It reads sizes and times, keeps no output. */
export const watchApp = (app) =>
  app.evaluate(({ ipcMain, webContents, app: a }) => {
    const now = () => Math.round(performance.timeOrigin + performance.now())
    const seen = (globalThis.__reopen = { installed: now(), calls: [], pane: [], blocks: [] })
    let beat = now()
    setInterval(() => {
      const t = now()
      if (t - beat > 25) {
        seen.blocks.push([beat, t - beat])
      }
      beat = t
    }, 5)
    const WANTED =
      /"type":"(exportHandoverState|importHandoverState|completeHandoverRetirement|rebindEndpoint|takePendingOutput|getSnapshot|createOrAttach)"/
    const { statSync } = process.getBuiltinModule('node:fs')
    const { Socket } = process.getBuiltinModule('node:net')
    const { push, write } = Socket.prototype
    const state = new WeakMap()
    const of = (s) => {
      if (!state.has(s)) {
        state.set(s, { asked: new Map(), head: '', size: 0 })
      }
      return state.get(s)
    }
    Socket.prototype.write = function (data, ...rest) {
      const kind = WANTED.exec(typeof data === 'string' ? data : data?.toString?.('latin1'))?.[1]
      if (kind) {
        for (const l of data.toString().split('\n').filter(Boolean)) {
          try {
            const m = JSON.parse(l)
            if (WANTED.test(`"type":"${m.type}"`)) {
              const c = { kind: m.type, session: m.payload?.sessionId, asked: now() }
              if (m.payload?.includeSnapshot) {
                c.full = true
              }
              if (m.payload?.bundlePath) {
                c.file = statSync(m.payload.bundlePath).size
              }
              seen.calls.push(c)
              of(this).asked.set(String(m.id), c)
            }
          } catch {}
        }
      }
      return write.call(this, data, ...rest)
    }
    // Every line is followed from its first byte, whether or not an answer is awaited.
    Socket.prototype.push = function (chunk, enc) {
      const s = state.get(this)
      if (s && chunk) {
        const b = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
        for (let from = 0; from < b.length;) {
          const at = b.indexOf(10, from),
            to = at === -1 ? b.length : at
          if (s.head.length < 400) {
            s.head += b.toString('latin1', from, Math.min(to, from + 400))
          }
          s.size += to - from
          if (at !== -1) {
            const id = /"id":"?([^",}]+)/.exec(s.head)?.[1],
              c = s.asked.get(id)
            if (c) {
              s.asked.delete(id)
              c.answered = now()
              c.bytes = s.size
            }
            s.head = ''
            s.size = 0
          }
          from = to + 1
        }
      }
      return push.call(this, chunk, enc)
    }
    /** Numbered lines in the long strings of a message to the window. */
    const count = (v, depth = 0) => {
      if (typeof v === 'string') {
        return v.length > 20000 ? (v.match(/P\d+# /g)?.length ?? 0) : 0
      }
      return v && typeof v === 'object' && depth < 4
        ? Object.values(v).reduce((n, x) => n + count(x, depth + 1), 0)
        : 0
    }
    const patch = (wc) => {
      if (!wc.__reopen) {
        wc.__reopen = true
        const { send } = wc
        wc.send = function (channel, ...args) {
          const lines = /pty|term/i.test(channel) ? count(args) : 0
          if (lines) {
            seen.pane.push({ sent: channel, id: args[0]?.id, at: now(), lines })
          }
          return send.call(this, channel, ...args)
        }
      }
    }
    webContents.getAllWebContents().forEach(patch)
    a.on('web-contents-created', (_, wc) => patch(wc))
    const wrap = (channel, f) =>
      /pty|term/i.test(channel)
        ? async function (event, ...args) {
            const at = now(),
              v = await f.call(this, event, ...args),
              lines = count(v)
            if (lines) {
              seen.pane.push({
                reply: channel,
                id: v?.id ?? args[0]?.id ?? args[0]?.sessionId,
                asked: at,
                at: now(),
                lines
              })
            }
            return v
          }
        : f
    const { handle } = ipcMain
    ipcMain.handle = function (channel, f) {
      return handle.call(this, channel, wrap(channel, f))
    }
    for (const [channel, f] of ipcMain._invokeHandlers ?? []) {
      ipcMain._invokeHandlers.set(channel, wrap(channel, f))
    }
    return true
  })

/** In the window: every change of the numbers on the visible terminal's screen. */
export const PAGE = () => {
  if (globalThis.__screen) {
    return
  }
  const log = (globalThis.__screen = [])
  let was = '',
    beat = performance.now()
  globalThis.__blocks = []
  setInterval(() => {
    const t = performance.now()
    if (t - beat > 25) {
      globalThis.__blocks.push([Math.round(performance.timeOrigin + beat), Math.round(t - beat)])
    }
    beat = t
  }, 5)
  setInterval(() => {
    const rows = [...document.querySelectorAll('.terminal-pane-root .xterm-rows')].find((e) =>
      e.checkVisibility()
    )
    if (!rows || log.length > 4000) {
      return
    }
    const n = [...rows.children]
      .map((e) => /^P(\d+)#/.exec(e.textContent)?.[1])
      .filter(Boolean)
      .map(Number)
    const key = n.length ? `${n[0]} ${n.at(-1)}` : ''
    if (key && key !== was) {
      was = key
      log.push([
        Math.round(performance.timeOrigin + performance.now()),
        n[0],
        n.at(-1),
        n.length,
        n.every((v, i) => !i || v === n[i - 1] + 1) ? 1 : 0
      ])
    }
  }, 20)
}

/** The first moment the screen is unbroken and at most a second behind what was written. `wrote` is [[line, time], …]. */
export const correctAt = (screen, wrote) => {
  for (const [t, , last, n, whole] of screen) {
    const due = wrote.findLast((w) => w[1] <= t - 1000)?.[0] ?? wrote[0][0] - 1
    if (whole && n > 5 && last >= due) {
      return t
    }
  }
  return null
}
