// gen.mjs <home> <seed> <phase 1|2>: writes (or appends to) generated agent sessions
import { mkdirSync, writeFileSync, appendFileSync, utimesSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
const [home, sd, phase] = [process.argv[2], Number(process.argv[3]), Number(process.argv[4])]
let seed = sd
const rnd = () => {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}
const int = (n) => Math.floor(rnd() * n),
  pick = (x) => x[int(x.length)]
const uuid = () => 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, () => int(16).toString(16))
const W = [
  'daemon',
  'spool',
  'replay',
  'render',
  'café',
  'naïve',
  '日本語',
  '検索',
  'ǅungla',
  'İstanbul',
  '😀',
  'terminal',
  'src/main/app.ts',
  'useAppStore',
  'foo_bar',
  'don’t',
  'fix',
  'the',
  'and',
  'sqlite',
  'token',
  'budget',
  '\ud83d',
  '\u202e',
  'ﬁle',
  '<system-reminder>hidden</system-reminder>',
  '<ide_opened_file>The user opened x</ide_opened_file>',
  '\u0000',
  '\t',
  '\n',
  '"q"',
  '\\'
]
const text = (n = 1 + int(25)) => Array.from({ length: n }, () => pick(W)).join(' ')
const MODELS = [
  'claude-opus-4-8',
  'claude-sonnet-4-5-20250929',
  'claude-haiku-5-5',
  'claude-3-5-sonnet-20241022',
  '<synthetic>',
  'us.anthropic.claude-opus-4-1-20250805-v1:0',
  'claude-unknown-9',
  undefined,
  'claude-fable-5-2'
]
const base = Date.UTC(2026, 11, 1)
let clock = base
const ts = () => new Date((clock += int(3e6))).toISOString()
const cwds = ['/work/alpha', '/work/alpha/sub', '/work/beta', '/work/日本']
const msgIds = Array.from({ length: 60 }, uuid)
const lines = []
function claude(sid0, cwd0) {
  let sid = sid0,
    cwd = cwd0
  const alt = uuid()
  const o = []
  const n = 2 + int(30)
  for (let i = 0; i < n; i++) {
    const x = rnd()
    if (sid0[0] < '6') {
      sid = rnd() < 0.2 ? alt : sid0
      cwd = rnd() < 0.3 ? pick(cwds) : cwd0
    }
    if (x < 0.35) {
      o.push({
        type: 'user',
        sessionId: sid,
        cwd,
        gitBranch: pick(['main', 'feat/x']),
        timestamp: ts(),
        uuid: uuid(),
        message: {
          role: 'user',
          content:
            rnd() < 0.5
              ? text()
              : [
                  { type: 'text', text: text() },
                  ...(rnd() < 0.3
                    ? [{ type: 'tool_result', tool_use_id: 't', content: text() }]
                    : [])
                ]
        }
      })
    } else if (x < 0.8) {
      const u = () => pick([0, 5, int(5000), 150000, 250000])
      const c = u()
      o.push({
        type: 'assistant',
        sessionId: sid,
        cwd,
        timestamp: ts(),
        uuid: uuid(),
        requestId: pick([undefined, `req_${int(40)}`]),
        message: {
          id: pick(msgIds),
          role: 'assistant',
          model: pick(MODELS),
          content: [
            { type: 'text', text: text() },
            ...(rnd() < 0.3
              ? [{ type: 'tool_use', id: 't', name: 'Bash', input: { command: text(3) } }]
              : [])
          ],
          usage:
            rnd() < 0.05
              ? null
              : {
                  input_tokens: u(),
                  output_tokens: u(),
                  cache_read_input_tokens: u(),
                  cache_creation_input_tokens: c,
                  ...(rnd() < 0.5
                    ? { cache_creation: { ephemeral_1h_input_tokens: int(c + 100) } }
                    : {}),
                  ...(rnd() < 0.1 ? { speed: 'fast' } : {})
                }
        }
      })
    } else {
      o.push(
        pick([
          { type: 'custom-title', customTitle: text(4), sessionId: sid },
          { type: 'ai-title', aiTitle: text(4) },
          { type: 'summary', summary: text(5) },
          { type: 'last-prompt', lastPrompt: text(5) },
          { type: 'queue-operation', operation: 'enqueue', content: text(3) },
          { type: 'system', content: text(3) }
        ])
      )
    }
  }
  return o.map((r) => (rnd() < 0.03 ? JSON.stringify(r).slice(0, 40) : JSON.stringify(r)))
}
function codex(sid, cwd) {
  const o = [
    {
      timestamp: ts(),
      type: 'session_meta',
      payload: {
        id: sid,
        cwd,
        timestamp: ts(),
        git: { branch: 'main' },
        originator: 'codex_cli_rs'
      }
    },
    { timestamp: ts(), type: 'turn_context', payload: { cwd, model: 'gpt-5.5' } }
  ]
  let tot = 0
  for (let i = int(25); i >= 0; i--) {
    const x = rnd()
    tot += int(5000)
    o.push({
      timestamp: ts(),
      ...(x < 0.3
        ? { type: 'event_msg', payload: { type: 'user_message', message: text() } }
        : x < 0.6
          ? {
              type: 'response_item',
              payload: {
                type: 'message',
                role: pick(['user', 'assistant']),
                content: [{ type: pick(['input_text', 'output_text']), text: text() }]
              }
            }
          : x < 0.8
            ? {
                type: 'event_msg',
                payload: {
                  type: 'token_count',
                  info: {
                    total_token_usage: {
                      input_tokens: tot,
                      cached_input_tokens: 1,
                      output_tokens: 3,
                      reasoning_output_tokens: 0,
                      total_tokens: tot + 3
                    },
                    last_token_usage: { input_tokens: 5, output_tokens: 3, total_tokens: 8 }
                  }
                }
              }
            : { type: 'event_msg', payload: { type: 'agent_message', message: text() } })
    })
  }
  return o.map((r) => JSON.stringify(r))
}
const generic = {
  gemini: (s, c) => [
    { sessionId: s, projectHash: 'h', startTime: ts(), kind: 'main' },
    ...Array.from({ length: int(12) }, () => ({
      id: uuid(),
      timestamp: ts(),
      type: pick(['user', 'gemini']),
      content: pick([text(), [{ text: text() }]]),
      model: 'gemini-3',
      tokens: { input: int(99), output: 2, total: int(500) }
    }))
  ],
  copilot: (s, c) => [
    {
      type: 'session.start',
      timestamp: ts(),
      data: { sessionId: s, context: { cwd: c, branch: 'main' } }
    },
    ...Array.from({ length: int(12) }, () => ({
      type: pick(['user.message', 'assistant.message', 'session.model_change']),
      timestamp: ts(),
      data: { content: text(), newModel: 'gpt-x' }
    })),
    {
      type: 'session.shutdown',
      timestamp: ts(),
      data: { modelMetrics: { m: { usage: { inputTokens: 5, outputTokens: 9 } } } }
    }
  ],
  pi: (s, c) => [
    { type: 'session', id: s, cwd: c, timestamp: ts(), version: 3 },
    ...Array.from({ length: int(12) }, () => ({
      type: 'message',
      id: uuid(),
      timestamp: ts(),
      message: {
        role: pick(['user', 'assistant']),
        content: [{ type: 'text', text: text() }],
        model: 'm',
        usage: { input: 5, output: 3, totalTokens: 8 }
      }
    }))
  ]
}
const files = []
for (let i = 0; i < 60; i++) {
  const s = uuid(),
    c = pick(cwds)
  files.push([`.claude/projects/${c.replace(/[^a-z0-9]/gi, '-')}/${s}.jsonl`, () => claude(s, c)])
}
for (let i = 0; i < 40; i++) {
  const s = uuid(),
    c = pick(cwds)
  files.push([
    `.codex/sessions/2026/12/0${1 + int(9)}/rollout-2026-12-01T00-00-00-${s}.jsonl`,
    () => codex(s, c)
  ])
}
for (let i = 0; i < 20; i++) {
  for (const k of i < 2 ? ['gemini', 'copilot', 'pi'] : ['gemini', 'pi']) {
    const s = uuid(),
      c = pick(cwds)
    files.push([
      {
        gemini: `.gemini/tmp/p${i % 3}/chats/session-${s}.jsonl`,
        copilot: `.copilot/session-state/${s}/events.jsonl`,
        pi: `.pi/agent/sessions/--work--/${i}_${s}.jsonl`
      }[k],
      () => generic[k](s, c).map((r) => JSON.stringify(r))
    ])
  }
}
let k = 0
for (const [rel, make] of files) {
  const p = join(home, rel)
  k++
  const a = make()
  const b = make()
  const torn = rnd() < 0.15
  const hugeAt = k === 5 || k === 65
  const crlf = rnd() < 0.05 ? '\r\n' : '\n'
  if (hugeAt) {
    a.splice(
      2,
      0,
      JSON.stringify({
        type: 'user',
        sessionId: 'x',
        cwd: '/work/alpha',
        timestamp: ts(),
        message: { role: 'user', content: 'huge ' + 'lorem 日 '.repeat(600000) }
      })
    )
  }
  const bad = Buffer.from([0xff, 0xfe, 0xc3, 0x28, 0x0a])
  const t = 1.7969e9 + k * 60
  if (phase === 1) {
    mkdirSync(dirname(p), { recursive: true })
    let body = Buffer.concat([
      Buffer.from(a.join(crlf) + (torn ? '' : '\n')),
      ...(k % 11 === 0 && !torn ? [bad] : [])
    ])
    if (torn) {
      body = body.subarray(0, body.length - int(30))
    }
    writeFileSync(p, k % 37 === 0 ? '' : body)
    utimesSync(p, t, t)
  } else if (k % 2 === 0) {
    appendFileSync(p, `${b.slice(1).join('\n')}\n`)
    utimesSync(p, t + 90000, t + 90000)
  } else if (k % 9 === 0) {
    writeFileSync(p, `${b.join('\n')}\n`)
    utimesSync(p, t + 90001, t + 90001)
  }
}
