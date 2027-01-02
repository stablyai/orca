// history.mjs OUT: made-up Claude and Codex history, so the usage and history helpers have work. Never real transcripts.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const out = process.argv[2],
  J = JSON.stringify,
  now = Date.now()
const a = join(out, '.claude/projects/-repo-app'),
  b = join(out, '.codex/sessions/2026/12/30')
mkdirSync(a, { recursive: true })
mkdirSync(b, { recursive: true })
for (let i = 0; i < 60; i++) {
  const id = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
    at = (t) => new Date(now - (i % 40) * 864e5 + t * 1000).toISOString(),
    c = [],
    x = []
  for (let t = 0; t < 120; t++) {
    c.push(
      J({
        type: 'user',
        sessionId: id,
        uuid: `u${i}-${t}`,
        timestamp: at(t),
        cwd: '/repo/app',
        message: { role: 'user', content: `please fix part ${t} ${'words '.repeat(60)}` }
      }),
      J({
        type: 'assistant',
        sessionId: id,
        uuid: `a${i}-${t}`,
        timestamp: at(t),
        cwd: '/repo/app',
        requestId: `q${i}-${t}`,
        message: {
          id: `m${i}-${t}`,
          role: 'assistant',
          model: 'claude-sonnet-4-6',
          content: [{ type: 'text', text: `done ${'more words '.repeat(80)}` }],
          usage: {
            input_tokens: 10 + t,
            output_tokens: 100,
            cache_read_input_tokens: 5000,
            cache_creation_input_tokens: 300
          }
        }
      })
    )
  }
  writeFileSync(join(a, `${id}.jsonl`), `${c.join('\n')}\n`)
  x.push(
    J({
      timestamp: at(0),
      type: 'session_meta',
      payload: {
        id,
        timestamp: at(0),
        cwd: '/repo/app',
        originator: 'codex_cli_rs',
        cli_version: '0.98.0',
        source: 'cli',
        model_provider: 'openai'
      }
    })
  )
  for (let t = 1; t < 120; t++) {
    x.push(
      J({
        timestamp: at(t),
        type: 'event_msg',
        payload: { type: 'user_message', message: `step ${t}` }
      }),
      J({
        timestamp: at(t),
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: `published ${'text '.repeat(200)}` }]
        }
      }),
      J({
        timestamp: at(t),
        type: 'event_msg',
        payload: {
          type: 'token_count',
          info: {
            total_token_usage: {
              input_tokens: 1000 * t,
              cached_input_tokens: 800 * t,
              output_tokens: 50 * t,
              reasoning_output_tokens: 0,
              total_tokens: 1050 * t
            },
            last_token_usage: {
              input_tokens: 1000,
              cached_input_tokens: 800,
              output_tokens: 50,
              reasoning_output_tokens: 0,
              total_tokens: 1050
            },
            model_context_window: 272000
          }
        }
      })
    )
  }
  writeFileSync(join(b, `rollout-2026-12-30T10-00-00-${id}.jsonl`), `${x.join('\n')}\n`)
}
