import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildSplitTranscriptResult } from '../../workspaces/cleanup/chat-history/chat-history-cleanup-telemetry-builder'
import { expect, it, vi } from 'vitest'
import {
  configureRemoteAiVaultSessionDelete,
  getRemoteAiVaultSessionDeleteDeps,
  removeAiVaultSessionPathPermanently
} from './ai-vault-remote-delete-registry'
import {
  deleteAiVaultSessionForRemoteClient,
  deleteHostAiVaultSessionsPermanently
} from './host-session-delete'

it('invalidates an already deleted transcript when the next safety check aborts', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-transcript-cancel-'))
  vi.stubEnv('CLAUDE_CONFIG_DIR', root)
  const project = join(root, 'projects', 'example')
  mkdirSync(project, { recursive: true })
  const first = join(project, '00000001-0000-4000-8000-000000000000.jsonl')
  const second = join(project, '00000002-0000-4000-8000-000000000000.jsonl')
  writeFileSync(first, '{}\n')
  writeFileSync(second, '{}\n')
  const previousDeps = getRemoteAiVaultSessionDeleteDeps()
  const invalidated: string[] = []
  const notifications: string[][] = []
  configureRemoteAiVaultSessionDelete({
    onLocalSessionDeleted: () => {
      notifications.push([...invalidated])
    },
    removePath: removeAiVaultSessionPathPermanently,
    invalidateBackgroundCache: async (paths) => {
      invalidated.push(...paths)
    }
  })
  const abort = new AbortController()
  try {
    const result = deleteHostAiVaultSessionsPermanently(
      [
        { agent: 'claude', filePath: first },
        { agent: 'claude', filePath: second }
      ],
      async ({ filePath }) => {
        if (filePath === second) {
          abort.abort()
          abort.signal.throwIfAborted()
        }
        return true
      },
      abort.signal
    )
    await expect(result).rejects.toMatchObject({ name: 'AbortError' })
    expect(existsSync(first)).toBe(false)
    expect(existsSync(second)).toBe(true)
    expect(invalidated).toEqual([first])
    expect(notifications).toEqual([[first]])
  } finally {
    configureRemoteAiVaultSessionDelete(previousDeps)
    vi.unstubAllEnvs()
    rmSync(root, { recursive: true, force: true })
  }
})

it('distinguishes a removed transcript from an absent one after cache invalidation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-paired-delete-'))
  const previousDeps = getRemoteAiVaultSessionDeleteDeps()
  const events: string[] = []
  vi.stubEnv('CLAUDE_CONFIG_DIR', root)
  try {
    const project = join(root, 'projects', 'example')
    mkdirSync(project, { recursive: true })
    const filePath = join(project, '00000003-0000-4000-8000-000000000000.jsonl')
    writeFileSync(filePath, '{}\n')
    configureRemoteAiVaultSessionDelete({
      removePath: removeAiVaultSessionPathPermanently,
      invalidateBackgroundCache: async () => {
        events.push('invalidated')
      },
      onLocalSessionDeleted: (reason) => {
        events.push(reason ?? 'notify')
      }
    })
    const rejected = await deleteAiVaultSessionForRemoteClient({ agent: 'claude', filePath: '' })
    expect(rejected.outcome).toBe('rejected')
    expect(events).toEqual([])
    const result = await deleteAiVaultSessionForRemoteClient({ agent: 'claude', filePath })
    expect(result.outcome).toBe('deleted')
    expect(existsSync(filePath)).toBe(false)
    expect(events).toEqual(['invalidated', 'notify'])

    const companion = join(root, 'session-env', '00000003-0000-4000-8000-000000000000')
    mkdirSync(companion, { recursive: true })
    const retry = await deleteAiVaultSessionForRemoteClient({ agent: 'claude', filePath })
    expect(retry).toEqual({ outcome: 'deleted' })
    expect(existsSync(companion)).toBe(false)
    expect(events.splice(0)).toEqual(['invalidated', 'notify', 'invalidated', 'already-absent'])

    writeFileSync(filePath, '')
    const target = { agent: 'claude', filePath } as const
    const batch = await deleteHostAiVaultSessionsPermanently([target], async () => true)
    expect(batch).toEqual({ deleted: 1, failed: 0, freedBytes: 0 })
    expect(events.splice(0)).toEqual(['invalidated', 'notify'])

    const again = await deleteHostAiVaultSessionsPermanently([target], async () => true)
    expect(again).toEqual({ deleted: 0, failed: 0, freedBytes: 0, alreadyAbsent: 1 })
    expect(events.splice(0)).toEqual(['invalidated', 'already-absent'])

    writeFileSync(filePath, 'gone')
    const moved = await deleteHostAiVaultSessionsPermanently([target], async () => {
      rmSync(filePath)
      return true
    })
    expect(moved).toEqual({ deleted: 0, failed: 0, freedBytes: 0, alreadyAbsent: 1 })
    const totals = buildSplitTranscriptResult(2, moved, 0, { deleted: 0, failed: 0, freedBytes: 0 })
    expect(totals).toMatchObject({ alreadyAbsent: 1, deleted: 0, failed: 0, freedBytes: 0 })
    expect(totals.byAgent?.claude).toEqual({ deleted: 0, bytes: 0, failed: 0, kept: 1 })
    expect(events.splice(0)).toEqual(['invalidated', 'already-absent'])

    writeFileSync(filePath, 'once')
    const results = await Promise.all([
      deleteHostAiVaultSessionsPermanently([target]),
      deleteHostAiVaultSessionsPermanently([target])
    ])
    expect(results).toContainEqual({ deleted: 1, failed: 0, freedBytes: 4 })
    expect(results).toContainEqual({ deleted: 0, failed: 0, freedBytes: 0, alreadyAbsent: 1 })
    expect(events.sort()).toEqual(['already-absent', 'invalidated', 'invalidated', 'notify'])
  } finally {
    configureRemoteAiVaultSessionDelete(previousDeps)
    vi.unstubAllEnvs()
    rmSync(root, { recursive: true, force: true })
  }
})

it('checks cleanup eligibility after a competing Trash request releases the transcript', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-cleanup-turn-'))
  const previousDeps = getRemoteAiVaultSessionDeleteDeps()
  vi.stubEnv('CLAUDE_CONFIG_DIR', root)
  try {
    const project = join(root, 'projects', 'example')
    mkdirSync(project, { recursive: true })
    const filePath = join(project, '00000004-0000-4000-8000-000000000000.jsonl')
    writeFileSync(filePath, 'keep')
    const target = { agent: 'claude', filePath } as const
    let eligible = true
    let cleanup: ReturnType<typeof deleteHostAiVaultSessionsPermanently> | undefined
    const events: string[] = []
    configureRemoteAiVaultSessionDelete({
      removePath: async () => {
        cleanup = deleteHostAiVaultSessionsPermanently([target], async () => eligible)
        await new Promise<void>((resolve) => setImmediate(resolve))
        eligible = false
        throw new Error('Trash unavailable')
      },
      onLocalSessionDeleted: () => {
        events.push('notify')
      }
    })
    const first = await deleteAiVaultSessionForRemoteClient(target)
    expect(first.outcome).toBe('failed')
    expect(await cleanup).toEqual({ deleted: 0, failed: 0, freedBytes: 0 })
    expect(existsSync(filePath)).toBe(true)
    expect(events).toEqual([])

    const switched = await deleteHostAiVaultSessionsPermanently([target], async () => {
      vi.stubEnv('CLAUDE_CONFIG_DIR', join(root, 'other-profile'))
      return true
    })
    expect(switched).toEqual({ deleted: 0, failed: 1, freedBytes: 0 })
    expect(existsSync(filePath)).toBe(true)
    expect(events).toEqual([])
  } finally {
    configureRemoteAiVaultSessionDelete(previousDeps)
    vi.unstubAllEnvs()
    rmSync(root, { recursive: true, force: true })
  }
})
