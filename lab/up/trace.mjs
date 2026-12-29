/** Runs inside the app's main process: which numbered lines arrive from the terminal service, and which go to the screen. */
export const startTrace = (app) =>
  app.evaluate(({ ipcMain, app: a, webContents }) => {
    const log = (globalThis.__lab = [])
    const range = (s) => {
      const m = [...s.matchAll(/H(\d+)# /g)]
      return m.length ? [+m[0][1], +m.at(-1)[1], m.length] : null
    }
    const add = (from, s, more) => {
      const r = log.length < 60000 && range(s)
      if (r) {
        log.push([Math.round(performance.now()), from, ...r, more])
      }
    }
    const { Socket } = process.getBuiltinModule('node:net')
    const ids = new WeakMap()
    let next = 0
    const { push } = Socket.prototype
    Socket.prototype.push = function (chunk, enc) {
      if (chunk?.includes?.('H')) {
        if (!ids.has(this)) {
          ids.set(this, ++next)
        }
        add(`service ${ids.get(this)}`, chunk.toString('latin1'), { len: chunk.length })
      }
      return push.call(this, chunk, enc)
    }
    const text = (v) => (typeof v === 'string' ? v : (JSON.stringify(v) ?? ''))
    const meta = (p) =>
      Object.fromEntries(
        Object.entries(p && typeof p === 'object' ? p : {}).filter(
          ([k, v]) =>
            /seq|length|chars|transformed|snapshotSeq|provider|early/i.test(k) &&
            typeof v !== 'string'
        )
      )
    const patch = (wc) => {
      if (wc.__lab) {
        return
      }
      wc.__lab = true
      const { send } = wc
      wc.send = function (channel, ...args) {
        const s = text(args)
        if (s.includes('H')) {
          add(`send ${channel}`, s, meta(args[0]))
        }
        return send.call(this, channel, ...args)
      }
    }
    webContents.getAllWebContents().forEach(patch)
    a.on('web-contents-created', (_, wc) => patch(wc))
    const wrap = (channel, f) =>
      async function (...args) {
        const v = await f.apply(this, args)
        if (/^(pty|terminal)/i.test(channel)) {
          const s = text(v)
          if (s.includes('H')) {
            add(`reply ${channel}`, s, meta(v))
          }
        }
        return v
      }
    const { handle } = ipcMain
    ipcMain.handle = function (channel, f) {
      return handle.call(this, channel, wrap(channel, f))
    }
    for (const [channel, f] of ipcMain._invokeHandlers ?? []) {
      ipcMain._invokeHandlers.set(channel, wrap(channel, f))
    }
    return true
  })
export const readTrace = (app) => app.evaluate(() => globalThis.__lab ?? null)
