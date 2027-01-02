// corpus.mjs ROOT OUT MB SEED: synthetic Claude and Codex history plus a chat journal. Never real transcripts.
import { execFileSync } from 'node:child_process'
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'
const [, , ROOT, out, mb, seed] = process.argv
rmSync(out, { recursive: true, force: true })
const projects = join(out, '.claude/projects'), codex = join(out, '.codex/sessions/2026/12/30')
for (const d of [projects, codex, join(out, 'ud'), join(out, 'chat')]) mkdirSync(d, { recursive: true })
const { writeToolHeavyCorpus } = await import(pathToFileURL(join(ROOT, 'config/scripts/performance/session-search/session-search-tool-heavy-corpus.ts')))
const c = await writeToolHeavyCorpus({ parentDir: projects, targetBytes: Number(mb) * 2 ** 20, toolShare: 0.7, seed: Number(seed) })
renameSync(c.root, join(projects, '-repo-app'))
const claude = c.files.map((f) => ({ id: basename(f, '.jsonl'), path: relative(out, join(projects, '-repo-app', basename(f))) }))
const J = JSON.stringify
const { readFileSync, appendFileSync } = await import('node:fs')
claude.forEach((f, i) => {
  // Usage counts only answers with tokens, which the search corpus leaves out.
  const rows = Array.from({ length: 40 }, (_, t) => J({ type: 'assistant', sessionId: f.id, timestamp: new Date(Date.now() - (i % 40) * 864e5 - t * 6e4).toISOString(), cwd: `/repo/app-${i % 7}`, requestId: `q${i}-${t}`, message: { id: `m${i}-${t}`, role: 'assistant', model: t % 3 ? 'claude-sonnet-4-6' : 'claude-opus-4-6', content: [{ type: 'text', text: 'done' }], usage: { input_tokens: 10 + t, output_tokens: 100 + t, cache_read_input_tokens: 5000, cache_creation_input_tokens: 300 } } }))
  appendFileSync(join(out, f.path), `${rows.join('\n')}\n`)
})
for (let i = 0; i < Number(mb) * 2; i++) {
  const id = `00000000-0000-7000-8000-${String(i).padStart(12, '0')}`
  const at = (t) => new Date(Date.now() - (i % 40) * 864e5 + t * 1000).toISOString()
  const rows = [J({ timestamp: at(0), type: 'session_meta', payload: { id, timestamp: at(0), cwd: `/repo/app-${i % 7}`, originator: 'codex_cli_rs', cli_version: '0.98.0', source: 'cli', model_provider: 'openai', git: { branch: 'main' } } }), J({ timestamp: at(0), type: 'turn_context', payload: { cwd: `/repo/app-${i % 7}`, model: 'gpt-5.2-codex', approval_policy: 'never' } })]
  for (let t = 1; t < 60; t++) {
    const total = { input_tokens: 1000 * t, cached_input_tokens: 800 * t, output_tokens: 50 * t, reasoning_output_tokens: 10 * t, total_tokens: 1050 * t }
    rows.push(J({ timestamp: at(t), type: 'event_msg', payload: { type: 'user_message', message: `reattach the terminal ${t}` } }), J({ timestamp: at(t), type: 'response_item', payload: { type: 'function_call_output', call_id: `c${t}`, output: 'stale session cursor '.repeat(120) } }), J({ timestamp: at(t), type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: `published the snapshot ${t}` }] } }), J({ timestamp: at(t), type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: total, last_token_usage: { input_tokens: 1000, cached_input_tokens: 800, output_tokens: 50, reasoning_output_tokens: 10, total_tokens: 1050 }, model_context_window: 272000 } } }))
  }
  writeFileSync(join(codex, `rollout-2026-12-30T10-00-00-${id}.jsonl`), `${rows.join('\n')}\n`)
}
execFileSync(join(ROOT, 'node_modules/.bin/bun'), ['--conditions=orca-source', `--tsconfig-override=${join(ROOT, 'tsconfig.json')}`, join(import.meta.dirname, 'seed.ts'), ROOT, join(out, 'chat/agent-session-domain.db'), '30', '100', seed], { stdio: 'inherit', cwd: ROOT })
writeFileSync(join(out, 'corpus.json'), J({ claude }))
