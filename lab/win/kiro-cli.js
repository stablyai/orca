// Stand-in chat agent: streams a tick a second for TURN seconds, then ends the turn.
const fs = require('fs'),
  L = process.env.USERPROFILE + '/kiro.log',
  a = process.argv.slice(2)
const log = (...x) =>
  fs.appendFileSync(
    L,
    new Date().toISOString().slice(11, 19) + ' ' + process.pid + ' ' + x.join(' ') + '\n'
  )
if (a.includes('--version') || a[0] === 'version') {
  console.log('kiro-cli 3.9.0')
  process.exit()
}
if (a.includes('--list-models')) {
  console.log(JSON.stringify({ models: [{ model_id: 'auto' }], default_model: 'auto' }))
  process.exit()
}
if (a[0] !== 'acp') {
  console.log('{}')
  process.exit()
}
log('START', a.join(' '))
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n')
const secs = () => {
  try {
    return Number(fs.readFileSync(process.env.USERPROFILE + '/turn-seconds', 'utf8'))
  } catch {
    return 60
  }
}
let running = null
const done = (why) => {
  log('TURN', why, running?.n)
  process.exit(0)
}
for (const s of ['SIGTERM', 'SIGHUP', 'SIGINT'])
  process.on(s, () => done(running ? 'CUT by ' + s : 'idle ' + s))
process.stdin.on('end', () => done(running ? 'CUT by stdin end' : 'idle stdin end'))
let b = ''
process.stdin.on('data', (d) => {
  b += d
  let i
  while ((i = b.indexOf('\n')) >= 0) {
    const l = b.slice(0, i)
    b = b.slice(i + 1)
    if (l.trim()) on(JSON.parse(l))
  }
})
function on(m) {
  if (m.method && !['session/update'].includes(m.method)) log(m.method)
  if (m.method === 'initialize')
    send({
      id: m.id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: 'kiro-cli', version: '3.9.0' },
        agentCapabilities: { loadSession: true, promptCapabilities: {} },
        authMethods: []
      }
    })
  else if (m.method === 'session/new')
    send({ id: m.id, result: { sessionId: 'sess_' + require('crypto').randomUUID() } })
  else if (m.method === 'session/load' || m.method === 'session/resume')
    send({ id: m.id, result: {} })
  else if (m.method === 'session/prompt') {
    const n = secs()
    let i = 0
    log('TURN begin', n, JSON.stringify(m.params.prompt).slice(0, 80))
    running = {
      n: 0,
      id: m.id,
      timer: setInterval(() => {
        i++
        running.n = i
        send({
          method: 'session/update',
          params: {
            sessionId: m.params.sessionId,
            update: {
              sessionUpdate: 'agent_message_chunk',
              content: { type: 'text', text: 'tick ' + i + ' ' }
            }
          }
        })
        if (i >= n) {
          clearInterval(running.timer)
          running = null
          log('TURN complete', i)
          send({ id: m.id, result: { stopReason: 'end_turn' } })
        }
      }, 1000)
    }
  } else if (m.method === 'session/cancel') {
    if (running) {
      clearInterval(running.timer)
      log('TURN cancelled at', running.n)
      send({ id: running.id, result: { stopReason: 'cancelled' } })
      running = null
    }
  } else if (m.id !== undefined && m.method) send({ id: m.id, result: {} })
}
