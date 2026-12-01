import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, expect } from 'vitest'
import type { AiVaultListArgs } from '../../../shared/ai-vault/contracts/ai-vault-types'
import { indexedAiVaultHostReader } from '../../../shared/ai-vault/sync/session-index'
import { SessionIndexStore } from './session-index-store'
import { conditionalAiVaultListResult } from './session-list-fingerprint'
import {
  historySession,
  listResult
} from '../structured-sessions/structured-session-ownership.test-support'

it('resumes an ordered host view across a restart and repairs a missing row from a full snapshot', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-session-index-'))
  const path = join(directory, 'index.sqlite')
  let store = new SessionIndexStore(path)
  try {
    const alice = historySession({ id: 'a', totalTokens: 11 })
    const bob = historySession({ id: 'b', totalTokens: 20 })
    const first = { ...listResult(), sessions: [alice, bob] }
    store.record('project', first, store.generation())
    store.close()
    store = new SessionIndexStore(path)
    const base = store.read('project')!
    expect(base.sessions).toEqual(first.sessions)
    const reader = indexedAiVaultHostReader()
    let current = base
    const read = (args: AiVaultListArgs) =>
      Promise.resolve(
        conditionalAiVaultListResult(current, args.afterFingerprint, args.force, args.sessionIndex)
      )
    await reader('host', {}, read)
    const repair = indexedAiVaultHostReader()
    await repair('host', {}, read)
    const newRows = [{ ...bob, totalTokens: 41 }, alice]
    current = store.record('project', { ...first, sessions: newRows }, store.generation())
    const sent = conditionalAiVaultListResult(
      current,
      conditionalAiVaultListResult(base, null).fingerprint,
      false,
      base.sessionIndex
    )
    expect(sent.sessionDelta?.order).toEqual([-1, 0])
    expect(sent.sessions).toEqual([newRows[0]])
    expect((await reader('host', {}, read)).sessions).toEqual(newRows)
    expect(
      (
        await repair('host', {}, async (args) => {
          const reply = await read(args)
          return reply.sessionDelta ? { ...reply, sessions: [] } : reply
        })
      ).sessions
    ).toEqual(newRows)
    const generation = store.generation()
    store.invalidate()
    store.record('project', first, generation)
    expect(store.read('project')).toBeNull()
  } finally {
    store.close()
    await rm(directory, { recursive: true, force: true })
  }
})
