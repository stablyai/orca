import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import type { OwnerMessageAuthor } from './owner-message-store'

const LOCAL = JSON.stringify({ kind: 'local', hostId: 'local' })
const claude = (pid: number) => ({ pid, platform: 'darwin' as const, startTime: `Mon ${pid}` })
const shell = (
  processIncarnation: string,
  paneKey: string,
  agentProcess: ReturnType<typeof claude> | null = null
): OwnerMessageAuthor => ({
  worktreeId: null,
  paneKey,
  orcaSessionId: null,
  processIncarnation,
  hostScope: LOCAL,
  agentProcess
})
const chat = (orcaSessionId: string): OwnerMessageAuthor => ({
  worktreeId: null,
  paneKey: null,
  orcaSessionId,
  processIncarnation: null,
  hostScope: null,
  agentProcess: null
})
const note = (title: string) => ({
  kind: 'note' as const,
  title,
  body: '',
  agent: null,
  model: null
})

let directory = ''
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orca-owner-messages-'))
})
afterEach(() => rmSync(directory, { recursive: true, force: true }))

it('finds a terminal agent’s messages by the shell it runs under after Orca restarts', () => {
  const path = join(directory, 'orchestration.db')
  const before = new OrchestrationDb(path)
  const asker = shell('pty-1:inc-1', 'tab_a:leaf', claude(700))
  const added = before.ownerMessages.add(asker, note('Ship it?'), 20)
  before.ownerMessages.add(chat('session-1'), note('From a chat'), 20)
  before.close()

  const after = new OrchestrationDb(path)
  const restored = shell('pty-1:inc-1', 'tab_b:leaf')
  expect(after.ownerMessages.listOf(restored, 'note').map((m) => m.id)).toEqual([added?.id])
  const nextAgent = shell('pty-1:inc-1', 'tab_b:leaf', claude(800))
  const newShell = shell('pty-1:inc-2', 'tab_a:leaf', claude(700))
  for (const stranger of [nextAgent, newShell, { ...restored, hostScope: '{"kind":"ssh"}' }]) {
    expect(after.ownerMessages.listOf(stranger, null)).toEqual([])
    expect(after.ownerMessages.removeOwn(stranger, 'note', added?.id ?? '')).toBe(false)
  }
  expect(after.ownerMessages.removeOwn(restored, 'note', added?.id ?? '')).toBe(true)
  expect(after.ownerMessages.listOf(chat('session-1'), null)).toHaveLength(1)
  after.close()
})

it('refuses an author past its open limit and lists no more than the byte cap', () => {
  const db = new OrchestrationDb(join(directory, 'orchestration.db'))
  const pane = shell('pty-1:inc-1', 'tab_a:leaf')
  expect(db.ownerMessages.add(pane, note('one'), 2)).not.toBeNull()
  expect(db.ownerMessages.add(pane, note('two'), 2)).not.toBeNull()
  expect(db.ownerMessages.add(pane, note('three'), 2)).toBeNull()
  const first = db.ownerMessages.listOpen(Number.MAX_SAFE_INTEGER).messages[0]
  const cap = Buffer.byteLength(JSON.stringify(first))
  expect(db.ownerMessages.listOpen(cap)).toMatchObject({ messages: [first], omitted: 1 })
  db.close()
})
