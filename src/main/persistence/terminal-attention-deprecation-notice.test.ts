import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { migrateTerminalAttentionDeprecationNotice } from './applying-settings/terminal-attention-deprecation-notice'
import {
  closeTestStores,
  createStore,
  readDataFile,
  testState,
  writeDataFile
} from './persistence-test-harness'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: { isEncryptionAvailable: () => false }
}))

describe('migrateTerminalAttentionDeprecationNotice', () => {
  it('queues the notice only for an opted-in profile that has not had it yet', () => {
    expect(
      migrateTerminalAttentionDeprecationNotice({ experimentalTerminalAttention: true })
    ).toEqual({ terminalAttentionDeprecationNotice: 'notice-pending' })
    for (const settings of [
      undefined,
      null,
      'corrupt',
      {},
      { experimentalTerminalAttention: false },
      { experimentalTerminalAttention: 'true' },
      { experimentalTerminalAttention: true, terminalAttentionDeprecationNotice: 'done' },
      { experimentalTerminalAttention: true, terminalAttentionDeprecationNotice: 'notice-pending' }
    ]) {
      expect(migrateTerminalAttentionDeprecationNotice(settings)).toEqual({})
    }
  })
})

describe('Terminal attention deprecation notice persistence', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-terminal-attention-notice-'))
  })

  afterEach(async () => {
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  it('queues the notice for an opted-in profile, drops the legacy key, and keeps it seen across restarts', async () => {
    writeDataFile({ schemaVersion: 1, settings: { experimentalTerminalAttention: true } })
    const store = createStore()
    const loaded = store.getSettings()
    expect(loaded.terminalAttentionDeprecationNotice).toBe('notice-pending')
    expect('experimentalTerminalAttention' in loaded).toBe(false)
    await store.flushAsync()
    await closeTestStores()

    // The legacy key is gone from disk, but the pending marker survives a quit before it shows.
    expect(readDataFile().settings).not.toHaveProperty('experimentalTerminalAttention')
    const reopened = createStore()
    expect(reopened.getSettings().terminalAttentionDeprecationNotice).toBe('notice-pending')
    reopened.updateSettings({ terminalAttentionDeprecationNotice: 'done' })
    await reopened.flushAsync()
    await closeTestStores()

    expect(createStore().getSettings().terminalAttentionDeprecationNotice).toBe('done')
  })

  it('never queues the notice for a profile that had the experiment off or never set it', async () => {
    writeDataFile({ schemaVersion: 1, settings: { experimentalTerminalAttention: false } })
    const optedOut = createStore().getSettings()
    expect(optedOut.terminalAttentionDeprecationNotice).toBeUndefined()
    expect('experimentalTerminalAttention' in optedOut).toBe(false)
    await closeTestStores()

    rmSync(testState.dir, { recursive: true, force: true })
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-terminal-attention-notice-'))
    writeDataFile({ schemaVersion: 1, settings: {} })
    expect(createStore().getSettings().terminalAttentionDeprecationNotice).toBeUndefined()
  })

  it('does not queue it again when a seen profile still carries the legacy key', () => {
    writeDataFile({
      schemaVersion: 1,
      settings: { experimentalTerminalAttention: true, terminalAttentionDeprecationNotice: 'done' }
    })
    expect(createStore().getSettings().terminalAttentionDeprecationNotice).toBe('done')
  })
})
