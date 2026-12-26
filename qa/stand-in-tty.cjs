// The stand-in typed into a terminal: keeps running, writes a transcript and runs the hooks Orca set up, as the real CLI does. Never the real CLI
const fs = require('node:fs'), path = require('node:path'), { spawnSync } = require('node:child_process'), { randomUUID } = require('node:crypto')
module.exports = function tty(launchLog, args) {
  const id = randomUUID(), cfg = process.env.CLAUDE_CONFIG_DIR || path.join(require('node:os').homedir(), '.claude'), cwd = process.cwd()
  const note = (m) => { try { fs.appendFileSync(`${launchLog}.turns.log`, `${new Date().toISOString()} pid=${process.pid} ${cwd} ${m}\n`) } catch {} }
  const file = path.join(cfg, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'), `${id}.jsonl`); let parent = null
  const row = (type, message) => { const uuid = randomUUID(); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.appendFileSync(file, JSON.stringify({ parentUuid: parent, isSidechain: false, userType: 'external', cwd, sessionId: id, version: '2.1.280', type, message, uuid, timestamp: new Date().toISOString() }) + '\n'); parent = uuid }
  const read = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')).hooks ?? {} } catch { return null } }
  const sources = [[path.join(cfg, 'settings.json'), null]]; args.forEach((a, i) => { if (a === '--plugin-dir') sources.push([path.join(args[i + 1], 'hooks', 'hooks.json'), args[i + 1]]); if (a === '--settings' && !args[i + 1]?.startsWith('{')) sources.push([args[i + 1], null]) })
  const fire = (event, more = {}) => { for (const [f, root] of sources) for (const group of read(f)?.[event] ?? []) for (const h of group.hooks ?? []) { if (!h.command) continue; const r = spawnSync('sh', ['-c', h.command], { input: JSON.stringify({ session_id: id, transcript_path: file, cwd, hook_event_name: event, ...more }), env: { ...process.env, ...(root ? { CLAUDE_PLUGIN_ROOT: root } : {}) }, encoding: 'utf8', timeout: 15000 }); note(`HOOK ${event} ${path.basename(f)} exit ${r.status}`) } }
  note(`TTY ${id} args=${args.join(' ').slice(0, 200)} hooks=${sources.map(([f]) => `${f}:${Object.keys(read(f) ?? {}).length}`).join(',')}`)
  process.stdout.write('Stand-in for Claude, not the real one\r\n'); fire('SessionStart', { source: 'startup' }); const prompt = 'terminal turn-1'
  row('user', { role: 'user', content: prompt }); fire('UserPromptSubmit', { prompt }); row('assistant', { role: 'assistant', id: 'msg_qa', type: 'message', model: 'fake', content: [{ type: 'text', text: 'Finished turn-1.' }], stop_reason: 'end_turn' }); fire('Stop'); process.stdout.write('READY for the next prompt\r\n> ')
  for (const s of ['SIGTERM', 'SIGHUP', 'SIGINT']) process.on(s, () => { note(`ENDED ${s}`); process.exit(0) }); process.stdin.resume(); setInterval(() => {}, 1e6)
}
