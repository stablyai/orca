import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AiVaultAgent } from '../../shared/ai-vault/contracts/ai-vault-types'
import { isolatedScanRoots, jsonLines } from './scanner-fixtures/session-scanner-test-fixtures'
import { prepareAiVaultSessionHandoffPrompts } from './session-handoff-prompt'
import { writeAiVaultSessionHandoffSnapshot } from './session-handoff-snapshot'
import { scanAiVaultSessions } from './session-scanner'

const ASK = 'Add a retry queue for the webhooks'
const ANSWER = 'Added it in src/queue.ts'
const ID = '11111111-2222-4333-8444-555555555555'

let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-handoff-'))
})
afterEach(async () => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  await rm(root, { recursive: true, force: true })
})

/** Session folders the host resolves from its own environment, as a hand-off checks them. */
function hostScanRoots() {
  vi.stubEnv('CODEX_HOME', join(root, 'codex'))
  vi.stubEnv('KIMI_CODE_HOME', join(root, 'kimi'))
  vi.stubEnv('DSH_HOME', join(root, 'dsh'))
  return {
    ...isolatedScanRoots(root),
    codexSessionsDir: join(root, 'codex', 'sessions'),
    kimiSessionsDir: join(root, 'kimi', 'sessions'),
    dshSessionsDir: join(root, 'dsh', 'sessions')
  }
}

async function write(path: string, content: unknown[] | Record<string, unknown>): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const text = Array.isArray(content) ? `${jsonLines(content)}\n` : JSON.stringify(content)
  await writeFile(path, /\.zstd?$/.test(path) ? zstdCompressSync(text) : text)
}

/** DeepSeek Harness appends one frame per record; a crash leaves the last one unfinished. */
async function writeTornFrames(path: string, records: unknown[]): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const frames = records.map((record) => zstdCompressSync(`${JSON.stringify(record)}\n`))
  await writeFile(path, Buffer.concat([...frames, frames[0].subarray(0, -6)]))
}

it('names a file holding the conversation when a row names metadata or a compressed log', async () => {
  const roots = hostScanRoots()
  const text = (value: string) => [{ type: 'text', text: value }]
  const grok = join(roots.grokSessionsDir, 'group')
  const kiro = join(roots.kiroSessionsDir, ID)
  const kimi = join(roots.kimiSessionsDir, 'work', 'session_1')
  const codex = join(roots.codexSessionsDir, '2026', '12', '01')
  await Promise.all([
    write(join(grok, 'a', 'summary.json'), { info: { id: 'a' }, session_summary: 'Queue' }),
    write(join(grok, 'a', 'chat_history.jsonl'), [
      { type: 'user', content: ASK },
      { type: 'assistant', content: ANSWER }
    ]),
    // An old Grok session without its chat has nothing to hand off.
    write(join(grok, 'b', 'summary.json'), { info: { id: 'b' }, session_summary: 'Old' }),
    write(join(roots.clineSessionsDir, 'c', 'c.json'), { session_id: 'c', prompt: ASK }),
    write(join(roots.clineSessionsDir, 'c', 'c.messages.json'), {
      messages: [
        { role: 'user', content: text(ASK) },
        { role: 'assistant', content: text(ANSWER) }
      ]
    }),
    write(`${kiro}.json`, { session_id: ID, title: 'Queue' }),
    write(`${kiro}.jsonl`, [
      { kind: 'Prompt', data: { content: [{ kind: 'text', data: ASK }] } },
      { kind: 'AssistantMessage', data: { content: [{ kind: 'text', data: ANSWER }] } }
    ]),
    write(join(kimi, 'state.json'), { title: 'Queue', agents: { lead: { type: 'main' } } }),
    write(join(kimi, 'agents', 'lead', 'wire.jsonl'), [
      {
        type: 'context.append_message',
        message: { role: 'user', origin: { kind: 'user' }, content: text(ASK) }
      },
      {
        type: 'context.append_loop_event',
        event: { type: 'content.part', part: { type: 'text', text: ANSWER } }
      }
    ]),
    write(join(codex, `rollout-2026-12-01T10-00-00-${ID}.jsonl.zst`), [
      { type: 'session_meta', payload: { id: ID, cwd: '/work' } },
      { type: 'event_msg', payload: { type: 'user_message', message: ASK } },
      {
        type: 'response_item',
        payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: ASK }] }
      },
      {
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: ANSWER }]
        }
      }
    ]),
    writeTornFrames(join(roots.dshSessionsDir, '--work--', 'd', 'session.v4.jsonl.zstd'), [
      { type: 'session', version: 4, id: 'd', createdAt: 1780000000000, cwd: '/work' },
      {
        type: 'user/message',
        data: { role: 'user', source: { kind: 'user' }, content: text(ASK) }
      },
      {
        type: 'assistant/message',
        data: { message: { role: 'assistant', source: { kind: 'model' }, content: text(ANSWER) } }
      }
    ])
  ])

  const { sessions, issues } = await scanAiVaultSessions(roots)
  const handedOff: Partial<Record<AiVaultAgent, boolean>> = {}
  const withoutFile: string[] = []
  for (const session of sessions) {
    const { full } = await prepareAiVaultSessionHandoffPrompts(session)
    const path = /^```text\n(.+)\n```$/m.exec(full ?? '')?.[1]
    if (!path) {
      withoutFile.push(session.title)
      continue
    }
    const named = await readFile(path, 'utf-8')
    await rm(path)
    handedOff[session.agent] = named.includes(ASK) && named.includes(ANSWER)
  }

  expect(issues).toEqual([])
  expect(handedOff).toEqual({
    grok: true,
    cline: true,
    kiro: true,
    kimi: true,
    codex: true,
    dsh: true
  })
  expect(withoutFile).toEqual(['Old'])
})

it('opens no file a client names outside the session folders', async () => {
  const { codexSessionsDir, kimiSessionsDir } = hostScanRoots()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const rollout = `rollout-2026-12-01T10-00-00-${ID}.jsonl.zst`
  const state = { agents: { main: { type: 'main' } } }
  await Promise.all([
    write(join(codexSessionsDir, rollout), [ASK]),
    write(join(codexSessionsDir, 'notes.zst'), [ASK]),
    write(join(root, 'private', rollout), [ASK]),
    write(join(root, 'private', 'session_1', 'state.json'), state),
    write(join(root, 'private', 'session_1', 'agents', 'main', 'wire.jsonl'), [ASK])
  ])
  const prepare = (agent: AiVaultAgent, filePath: string) =>
    writeAiVaultSessionHandoffSnapshot({ agent, filePath })

  const listed = await prepare('codex', join(codexSessionsDir, rollout))
  expect(await readFile(listed.transcriptPath ?? '', 'utf-8')).toContain(ASK)
  await rm(listed.transcriptPath ?? '')
  expect(await prepare('codex', join(codexSessionsDir, 'notes.zst'))).toEqual({})
  expect(await prepare('codex', join(root, 'private', rollout))).toEqual({})
  expect(await prepare('claude', join(codexSessionsDir, rollout))).toEqual({})
  const escape = [kimiSessionsDir, '..', '..', 'private', 'session_1', 'state.json'].join('/')
  expect(await prepare('kimi', escape)).toEqual({})
})
