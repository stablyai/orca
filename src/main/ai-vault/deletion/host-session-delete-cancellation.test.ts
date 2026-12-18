import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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

it('signals the desktop only after a paired deletion succeeds and its cache is invalidated', async () => {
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
      onLocalSessionDeleted: () => {
        events.push('notify')
      }
    })
    const rejected = await deleteAiVaultSessionForRemoteClient({ agent: 'claude', filePath: '' })
    expect(rejected.outcome).toBe('rejected')
    expect(events).toEqual([])
    const result = await deleteAiVaultSessionForRemoteClient({ agent: 'claude', filePath })
    expect(result.outcome).toBe('deleted')
    expect(existsSync(filePath)).toBe(false)
    expect(events).toEqual(['invalidated', 'notify'])
  } finally {
    configureRemoteAiVaultSessionDelete(previousDeps)
    vi.unstubAllEnvs()
    rmSync(root, { recursive: true, force: true })
  }
})
