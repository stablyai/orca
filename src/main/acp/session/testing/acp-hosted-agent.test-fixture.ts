/** An agent script for the hosted-session tests: answers every prompt but `hold`, and logs each
 *  one it was given. Under `goal` a first prompt starts one, it logs what reaches it, and it logs
 *  who each initialize says asks for permission. A `.holdpause` or `.holdresume` flag holds that
 *  goal answer until removed, and `.refuseresume` fails it. */
export const AGENT = `
const { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } = require('node:fs')
const [log, detached, initialized, goal] = process.argv.slice(-4)
let cancelHung
// Polls a flag file: the test holds an answer in this child process, which fake timers cannot reach.
const held = (flag, then) => existsSync(log + flag) ? setTimeout(() => held(flag, then), 20) : then()
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line)
  if (id === undefined) {
    if (method === 'session/cancel') {
      if (existsSync(log + '.logcancel')) appendFileSync(log, 'session cancel\\n')
      cancelHung?.()
    }
    return
  }
  const answer = (body) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...body }) + '\\n')
  const update = (update) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'hosted', update } }) + '\\n')
  const phase = (gjcPhase) => update({ sessionUpdate: 'session_info_update', updatedAt: '2026-01-01T00:00:00Z', _meta: { gjcPhase } })
  if (method === 'initialize') {
    appendFileSync(initialized, (params.clientCapabilities._meta?.gjc?.permissionHandling ?? 'agent') + '\\n')
    return answer({ result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } })
  }
  if (params?.operation === 'permission_mode.set') appendFileSync(log, 'permission_mode ' + params.input.mode + '\\n')
  if (method === '_gjc/sdk/query' && params.query === 'context.get') {
    // A turn ends while the next one already streams.
    if (existsSync(log + '.boundary')) {
      rmSync(log + '.boundary')
      phase('idle')
    }
    return answer({ result: { page: { items: [{ isStreaming: existsSync(log + '.streaming') }] } } })
  }
  if (goal !== 'no-goal' && method === '_gjc/sdk/query') {
    const prompted = readFileSync(log, 'utf8').split('\\n').some((line) => line && !/^(goal|session|permission_mode|opening)/.test(line))
    const status = !prompted ? 'none' : existsSync(log + '.paused') ? 'paused' : 'active'
    return answer({ result: { page: { items: [{ goal: { status } }] } } })
  }
  if (goal !== 'no-goal' && method === '_gjc/sdk/control') {
    const first = !readFileSync(log, 'utf8').includes('goal pause')
    appendFileSync(log, 'goal ' + params.input.op + '\\n')
    if (goal === 'refuses-first-pause' && first) return answer({ error: { code: -32603, message: 'busy' } })
    const { op } = params.input
    return held(op === 'pause' ? '.holdpause' : '.holdresume', () => {
      if (op === 'resume' && existsSync(log + '.refuseresume')) return answer({ error: { code: -32603, message: 'busy' } })
      if (op === 'pause') writeFileSync(log + '.paused', '')
      else rmSync(log + '.paused', { force: true })
      if (existsSync(log + '.logcancel')) appendFileSync(log, 'goal ' + op + ' answered\\n')
      answer({ result: {} })
    })
  }
  if (goal !== 'no-goal' && method === 'session/close') appendFileSync(log, 'session close\\n')
  if ((method === 'session/new' || method === 'session/load') && existsSync(log + '.slowopen')) {
    appendFileSync(log, 'opening\\n')
    const opens = () => existsSync(log + '.holdopen')
      ? setTimeout(opens, 50)
      : answer({ result: method === 'session/new' ? { sessionId: 'hosted' } : {} })
    return setTimeout(opens, 500)
  }
  if (method === 'session/close' && existsSync(log + '.refuseclose')) return answer({ error: { code: -32603, message: 'busy' } })
  if (method === 'session/new') return answer({ result: { sessionId: 'hosted', configOptions: [{ type: 'select', id: 'model', category: 'model', name: 'Preset', currentValue: 'team', options: [{ value: 'team', name: 'Team' }] }] } })
  if (method === '_test/attached' && existsSync(detached)) return answer({ error: { code: -32603, message: 'unreadable' } })
  if (method !== 'session/prompt') return answer({ result: {} })
  const text = params.prompt.map((block) => block.text ?? '').join('')
  appendFileSync(log, text + '\\n')
  update({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text } })
  if (text.startsWith('busy') && existsSync(log + '.streaming')) return answer({ error: { code: -32603, message: 'busy', data: { code: 'busy' } } })
  if (text === 'hang') {
    cancelHung = () => answer({ result: { stopReason: 'cancelled' } })
    return
  }
  phase('working')
  if (text === 'early-idle') {
    writeFileSync(log + '.streaming', '')
    phase('idle')
    return setTimeout(() => answer({ result: { stopReason: 'end_turn' } }), 1500)
  }
  if (!text.includes('hold')) answer({ result: { stopReason: 'end_turn' } })
  if (text === 'silent') {
    writeFileSync(log + '.streaming', '')
    phase('idle')
  }
})`
