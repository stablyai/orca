import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DaemonPtyAdapter } from '../daemon/providers/adapter/daemon-pty-adapter'
import { reconcileSeededPinnedClaudePtys } from '../daemon/providers/lifecycle/claude-pinned-pty-reconciliation'
import {
  _internals,
  attachClaudePinnedPtyPersistence,
  confirmSeededPinnedClaudePtys,
  createClaudePinnedPtyFilePersistence,
  getClaudeAccountChoiceForPty,
  getPinnedClaudeAccountIdForPty,
  hasSeededUnconfirmedPinnedClaudePtys,
  markClaudePtySpawnedOnActiveAccount,
  markPinnedClaudePtyExited,
  markPinnedClaudePtySpawned,
  readClaudePinnedPtyRegistryFile,
  seedPinnedClaudePtysFromPersistence
} from './claude-pinned-pty-registry'

describe('Claude pinned PTY registry', () => {
  afterEach(() => {
    _internals.reset()
  })

  it('names a pinned PTY until it exits, persisting each change', () => {
    const write = vi.fn()
    attachClaudePinnedPtyPersistence({ write })

    markPinnedClaudePtySpawned('pty-1', 'acct-1')
    expect(getPinnedClaudeAccountIdForPty('pty-1')).toBe('acct-1')
    expect(write).toHaveBeenLastCalledWith({ 'pty-1': 'acct-1' })

    markPinnedClaudePtyExited('pty-1')
    expect(getPinnedClaudeAccountIdForPty('pty-1')).toBeUndefined()
    expect(write).toHaveBeenLastCalledWith({})

    markPinnedClaudePtyExited('unpinned-pty')
    expect(write).toHaveBeenCalledTimes(2)
  })

  it('keeps an active-account choice across a restart without reporting it as pinned', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-pinned-pty-'))
    try {
      const filePath = join(dir, 'claude-pinned-pane-accounts.json')
      const persistence = createClaudePinnedPtyFilePersistence(filePath)
      const writes: Promise<void>[] = []
      attachClaudePinnedPtyPersistence({
        write: (entries) => void writes.push(Promise.resolve(persistence.write(entries)))
      })
      markClaudePtySpawnedOnActiveAccount('pty-1')
      await Promise.all(writes)

      _internals.reset()
      seedPinnedClaudePtysFromPersistence(await readClaudePinnedPtyRegistryFile(filePath))

      expect(getClaudeAccountChoiceForPty('pty-1')).toBe('__active__')
      expect(getPinnedClaudeAccountIdForPty('pty-1')).toBeUndefined()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('keeps restored PTYs the daemon still runs and drops the rest', () => {
    seedPinnedClaudePtysFromPersistence({ alive: 'acct-1', dead: 'acct-2' })
    expect(hasSeededUnconfirmedPinnedClaudePtys()).toBe(true)

    confirmSeededPinnedClaudePtys(['alive'])

    expect(getPinnedClaudeAccountIdForPty('alive')).toBe('acct-1')
    expect(getPinnedClaudeAccountIdForPty('dead')).toBeUndefined()
    expect(hasSeededUnconfirmedPinnedClaudePtys()).toBe(false)
  })

  it('keeps restored pins while an older daemon nobody asked may still run them', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-pinned-pty-'))
    const emptyDaemon = (protocolVersion: number): DaemonPtyAdapter =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reconciliation reads only these two members.
      ({ protocolVersion, listSessions: async () => [] }) as unknown as DaemonPtyAdapter
    try {
      writeFileSync(join(dir, 'daemon-v5.pid'), JSON.stringify({ pid: process.pid }))
      seedPinnedClaudePtysFromPersistence({ 'pty-1': 'acct-1' })

      await reconcileSeededPinnedClaudePtys(emptyDaemon(6), dir)
      expect(getPinnedClaudeAccountIdForPty('pty-1')).toBe('acct-1')

      await reconcileSeededPinnedClaudePtys(emptyDaemon(5), dir)
      expect(getPinnedClaudeAccountIdForPty('pty-1')).toBeUndefined()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('round-trips the registry file and ignores malformed entries', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-pinned-pty-'))
    try {
      const filePath = join(dir, 'claude-pinned-pane-accounts.json')
      await createClaudePinnedPtyFilePersistence(filePath).write({ 'pty-1': 'acct-1', 'pty-2': '' })

      expect(await readClaudePinnedPtyRegistryFile(filePath)).toEqual({ 'pty-1': 'acct-1' })
      expect(await readClaudePinnedPtyRegistryFile(join(dir, 'missing.json'))).toEqual({})
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
