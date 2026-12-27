// ask.cjs <user data> <folder> <host> <port>: is the real server answering, and does one of its terminals reach the address?
const fs = require('node:fs'),
  net = require('node:net')
const [ud, folder, host, port] = process.argv.slice(2)
const m = JSON.parse(fs.readFileSync(`${ud}/orca-runtime.json`)),
  ep = m.transports.find((t) => t.kind === 'unix').endpoint
const rpc = (method, params = null) =>
  new Promise((ok, no) => {
    const s = net.connect(ep)
    let b = ''
    s.setTimeout(20000, () => {
      s.destroy()
      no(new Error(`timeout ${method}`))
    })
    s.on('error', no)
    s.on('connect', () =>
      s.write(`${JSON.stringify({ id: '1', authToken: m.authToken, method, params })}\n`)
    )
    s.on('data', (d) => {
      b += d
      for (const l of b.split('\n').slice(0, -1)) {
        const x = JSON.parse(l)
        if (!x._keepalive) {
          s.destroy()
          return x.ok ? ok(x.result) : no(new Error(JSON.stringify(x.error)))
        }
      }
      b = b.slice(b.lastIndexOf('\n') + 1)
    })
  })
;(async () => {
  console.log('answers, app version', (await rpc('status.get')).appVersion)
  await rpc('repo.add', { path: folder, kind: 'folder' }).catch(() => {})
  const wt = (await rpc('worktree.list', {})).worktrees[0].id
  const t = (await rpc('terminal.create', { worktree: `id:${wt}` })).terminal.handle,
    n = String(Date.now())
  await rpc('terminal.send', {
    terminal: t,
    text: `nc -z -G 5 ${host} ${port}; echo LAN_$?_${n}`,
    enter: true
  })
  let r
  for (let i = 0; i < 60 && !r; i++) {
    await new Promise((k) => setTimeout(k, 300))
    r = new RegExp(`LAN_(\\d+)_${n}`).exec(
      JSON.stringify((await rpc('terminal.read', { terminal: t })).terminal.tail)
    )
  }
  console.log(
    'its terminal reaches the router:',
    r ? (r[1] === '0' ? 'connected' : `failed ${r[1]}`) : 'no answer'
  )
  await rpc('terminal.close', { terminal: t }).catch(() => {})
})().catch((e) => {
  console.log('NO ANSWER', e.message)
  process.exit(1)
})
