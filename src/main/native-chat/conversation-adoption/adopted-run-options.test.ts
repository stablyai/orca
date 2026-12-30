import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { adoptedRunOptions } from './adopted-run-options'

// Started with more access than its terminal had, a chat edits and runs what the person was asked about.

const settings = { model: 'claude-sonnet-5-6', effort: 'high', permissionMode: 'full-access' }

let folder = ''
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'orca-adopted-'))
})
afterEach(() => rm(folder, { recursive: true, force: true }))

async function optionsFrom(agent: string, rows: readonly object[], seed = settings) {
  const path = join(folder, 'conversation.jsonl')
  await writeFile(path, rows.map((row) => `${JSON.stringify(row)}\n`).join(''))
  return adoptedRunOptions(agent, path, seed)
}

async function optionsFromZst(agent: string, rows: readonly object[], seed = settings) {
  const path = join(folder, 'conversation.jsonl.zst')
  const jsonl = rows.map((row) => `${JSON.stringify(row)}\n`).join('')
  await writeFile(path, zstdCompressSync(Buffer.from(jsonl)))
  return adoptedRunOptions(agent, path, seed)
}

const claudeAsk = { type: 'user', permissionMode: 'default', message: { content: 'hi' } }
const claudeReply = { type: 'assistant', effort: 'low', message: { model: 'claude-haiku-5-5' } }
const codexTurn = (policy: object) => ({
  type: 'turn_context',
  payload: { model: 'gpt-5.4', ...policy }
})
const codexFull = codexTurn({
  approval_policy: 'never',
  sandbox_policy: { type: 'danger-full-access' }
})

it('keeps the last main turn of Claude, whatever stands around it', async () => {
  const kept = { model: 'claude-haiku-5-5', effort: 'low', permissionMode: 'ask' }
  const loose = { type: 'permission-mode', permissionMode: 'bypassPermissions' }
  const synthetic = { type: 'assistant', message: { model: '<synthetic>' } }
  expect(await optionsFrom('claude', [loose, claudeAsk, claudeReply, synthetic])).toEqual(kept)

  const sidechain = { ...claudeReply, isSidechain: true, permissionMode: 'bypassPermissions' }
  expect(await optionsFrom('claude', [claudeAsk, claudeReply, sidechain])).toEqual(kept)

  const largeResult = { type: 'user', toolUseResult: 'x'.repeat(3 * 1024 * 1024) }
  expect(await optionsFrom('claude', [claudeAsk, claudeReply, largeResult])).toEqual(kept)
})

it('asks where a Codex policy has no equal mode, and does not use an older turn', async () => {
  const between = codexTurn({
    approval_policy: 'on-request',
    approvals_reviewer: 'user',
    sandbox_policy: { type: 'workspace-write' }
  })
  expect(await optionsFrom('codex', [codexFull, between])).toEqual({
    model: 'gpt-5.4',
    permissionMode: 'ask'
  })
})

it('takes the stricter of terminal and Settings, and asks when nothing was recorded', async () => {
  const access = async (agent: string, rows: readonly object[], permissionMode: string) =>
    (await optionsFrom(agent, rows, { ...settings, permissionMode }))?.permissionMode
  expect(await access('codex', [codexFull], 'full-access')).toBe('full-access')
  expect(await access('codex', [codexFull], 'ask')).toBe('ask')
  expect(await access('claude', [claudeAsk, claudeReply], 'own')).toBe('ask')
  expect(await access('claude', [claudeReply], 'full-access')).toBe('ask')
})

it('does not carry an older turn effort onto a later model-bearing turn in compressed or plain transcripts', async () => {
  const earlier = codexTurn({
    model: 'gpt-5.3',
    effort: 'high',
    approval_policy: 'never',
    sandbox_policy: { type: 'danger-full-access' }
  })
  const later = codexTurn({
    model: 'gpt-5.4',
    approval_policy: 'never',
    sandbox_policy: { type: 'danger-full-access' }
  })
  const expected = { model: 'gpt-5.4', permissionMode: 'full-access' }
  expect(await optionsFrom('codex', [earlier, later])).toEqual(expected)
  expect(await optionsFromZst('codex', [earlier, later])).toEqual(expected)

  const claudeLaterNoEffort = { type: 'assistant', message: { model: 'claude-sonnet-5-6' } }
  const expectedClaude = { model: 'claude-sonnet-5-6', permissionMode: 'ask' }
  expect(await optionsFrom('claude', [claudeAsk, claudeReply, claudeLaterNoEffort])).toEqual(
    expectedClaude
  )
  expect(await optionsFromZst('claude', [claudeAsk, claudeReply, claudeLaterNoEffort])).toEqual(
    expectedClaude
  )
})
