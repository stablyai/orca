import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { aiVaultSessionAt } from '../../../../shared/ai-vault/session-display/ai-vault-session-test-fixture'
import { removeAiVaultSessionPathPermanently } from '../../../ai-vault/deletion/ai-vault-remote-delete-registry'
import { deleteHostAiVaultSession } from '../../../ai-vault/deletion/host-session-delete'
import {
  notifySessionHistoryDeletion,
  onSessionHistoryDeletion
} from '../../../ai-vault/deletion/session-history-deletion'
import { pluginAgentHistory, type PluginHistoryRead } from './plugin-agent-history'

it('does not share a pending history scan across a chat deletion', async () => {
  const pending = Promise.withResolvers<unknown>()
  const before = () => pending.promise
  const after = async () => ({ sessions: [] })
  const previous = pluginAgentHistory(before, before, null)
  notifySessionHistoryDeletion()
  const fresh = pluginAgentHistory(after, before, null)
  pending.resolve({ sessions: [{ ...aiVaultSessionAt('/project'), sessionId: 'deleted' }] })

  expect((await previous).sessions[0]?.sessionId).toBe('deleted')
  expect((await fresh).sessions).toEqual([])
  expect((await pluginAgentHistory(before, before, null)).sessions).toEqual([])
})

it('refreshes past a stale read made while background invalidation was failing', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-history-refresh-'))
  const project = join(root, 'projects', 'example')
  const sessionId = '00000001-0000-4000-8000-000000000000'
  const filePath = join(project, `${sessionId}.jsonl`)
  const row = { ...aiVaultSessionAt(project), sessionId, filePath }
  const read = async () => ({ sessions: existsSync(filePath) ? [row] : [] })
  let stale: PluginHistoryRead | undefined
  let refreshed: Promise<PluginHistoryRead> | undefined
  const unsubscribe = onSessionHistoryDeletion(() => {
    refreshed = pluginAgentHistory(read, read, null)
  })
  try {
    vi.stubEnv('CLAUDE_CONFIG_DIR', root)
    await mkdir(project, { recursive: true })
    await writeFile(filePath, '{}\n')
    const result = await deleteHostAiVaultSession(
      { agent: 'claude', filePath, executionHostId: 'local' },
      {
        removePath: removeAiVaultSessionPathPermanently,
        invalidateBackgroundCache: async () => {
          const previous = async () => ({ sessions: [row], fingerprint: 'old' })
          stale = await pluginAgentHistory(previous, read, null)
          throw new Error('Scanner disconnected')
        }
      }
    )
    expect(result.outcome).toBe('deleted')
    expect(stale?.sessions[0]?.sessionId).toBe(sessionId)
    expect((await refreshed)?.sessions).toEqual([])
  } finally {
    unsubscribe()
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  }
})
