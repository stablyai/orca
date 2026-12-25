// @orca-isolated-worker -- Suite hooks own the temporary SQL worker bundle.
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import {
  journalSqlReaderPath,
  journalSqlWorkerPath
} from '../../../native-chat/agent-session-journal/sql-writer/journal-sql-worker-bundle.test-fixture'
import { initializeJournalDomainDatabase } from '../../../native-chat/agent-session-journal/database/journal-domain-database'
import {
  journalDatabasePath,
  journalDomainDatabasePath
} from '../../../native-chat/agent-session-journal/database/journal-host-database'
import { openJournalDatabase } from '../../../native-chat/agent-session-journal/database/journal-database'
import { acquireOrcadInstanceLock } from '../../../orcad/instance-lock/orcad-instance-lock'
import {
  setLegacyJournalRetirementHost,
  type LegacyJournalRetirementEvent
} from '../../../native-chat/agent-session-journal/legacy-retirement/journal-legacy-retirement-outcome'
import * as legacyRetirementFiles from '../../../native-chat/agent-session-journal/legacy-retirement/journal-legacy-retirement-files'
import { retireAgentSessionRecordStore } from './agent-session-record-store-slot'
import * as startupOpen from './local-agent-session-record-store-startup-open'
import { chatJournalHostServing } from '../../../startup/runtime-startup/chat-journal-startup'
import { mainProcessState } from '../../../startup/main-process-state'
import { startOrcadAgentSessionRecordStoreOpen } from '../../../orcad/host-lifecycle/orcad-lifecycle'
import { markHostShuttingDown } from '../../../startup/quit/host-shutdown-state'
import { OrcaRuntimeWithGetWorktreePs } from '../../workspaces/process-listing/workspace-process-listing'

const profile = vi.hoisted(() => ({ directory: '' }))
vi.mock('../../../orca-profiles/profile-storage-paths', () => ({
  getProfileUserDataPath: () => profile.directory
}))

vi.mock('../../rpc/methods/host-management/managed-runtime-install', () => ({
  reclaimManagedRuntimeReleasesAtLaunch: () => {},
  startManagedRuntimeAutoUpdates: () => {}
}))

afterEach(async () => {
  mainProcessState.core.runtime = null
  await retireAgentSessionRecordStore(async (opened) => opened?.journalDatabase.close())
  setLegacyJournalRetirementHost(undefined)
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

it('does not migrate a legacy journal after its startup probe has been retired', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-journal-probe-'))
  profile.directory = root
  try {
    openJournalDatabase(journalDatabasePath(root)).db.close()
    const open = () =>
      startupOpen.startLocalAgentSessionRecordStoreOpen(
        {
          ...startupOpen.localAgentSessionRecordStoreLocation([], () => []),
          writerPath: journalSqlWorkerPath(),
          readerPath: journalSqlReaderPath()
        },
        Promise.resolve()
      ).opened
    const pending = open()
    await retireAgentSessionRecordStore(async (opened) => opened?.journalDatabase.close())
    await expect(pending).resolves.toBe(false)
    expect(existsSync(journalDomainDatabasePath(root))).toBe(false)

    // A subsequent owner can still migrate this empty journal without installing a chat host.
    await expect(open()).resolves.toBe(false)
    expect(existsSync(journalDomainDatabasePath(root))).toBe(true)
  } finally {
    await retireAgentSessionRecordStore(async (opened) => opened?.journalDatabase.close())
    rmSync(root, { recursive: true, force: true })
  }
})

it('reaches old-history retirement at serving on empty profiles through both hosts, unless shutting down', async () => {
  vi.stubEnv('ORCA_APP_VERSION', '1.0.1')
  const location = startupOpen.localAgentSessionRecordStoreLocation
  vi.spyOn(startupOpen, 'localAgentSessionRecordStoreLocation').mockImplementation((ids, bots) => ({
    ...location(ids, bots),
    writerPath: journalSqlWorkerPath(),
    readerPath: journalSqlReaderPath()
  }))
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const runtime = {
    recordStoreLocation: () => startupOpen.localAgentSessionRecordStoreLocation([], () => []),
    openAgentSessionRecordStore: OrcaRuntimeWithGetWorktreePs.prototype.openAgentSessionRecordStore,
    startPullRequestWatches: () => {},
    bots: { enabled: () => false, list: () => [] },
    listOrchestrationWorkerServers: async () => [],
    ensureOrchestrationPeerMailRelay: () => {}
  }

  Object.assign(mainProcessState.core, { runtime })
  const hosts = [
    async () => chatJournalHostServing(),
    async () => {
      const handle = await startOrcadAgentSessionRecordStoreOpen(null)
      handle.serving(runtime)
    }
  ]
  const withProfile = async (run: (filename: string) => Promise<void>) => {
    const root = mkdtempSync(join(tmpdir(), 'orca-old-history-serving-'))
    profile.directory = root
    const lock = acquireOrcadInstanceLock(root, {
      machineIdentity: () => 'temporary-test-machine',
      startedAtMs: () => null,
      incarnation: () => null
    })
    try {
      await run(journalDatabasePath(root))
    } finally {
      await retireAgentSessionRecordStore(async (opened) => opened?.journalDatabase.close())
      lock.release()
      rmSync(root, { recursive: true, force: true })
    }
  }
  for (const serve of hosts) {
    await withProfile(async (filename) => {
      // Brand-new profile with no chat DB or legacy journal files must not open the store or create DB files.
      const originalCompanions = legacyRetirementFiles.legacyCompanionsPresent
      let companionsDone: Promise<boolean> | undefined
      const companionsChecked = vi
        .spyOn(legacyRetirementFiles, 'legacyCompanionsPresent')
        .mockImplementation((file) => {
          companionsDone = originalCompanions(file)
          return companionsDone
        })
      await serve()
      await vi.waitFor(() => expect(companionsChecked).toHaveBeenCalledWith(filename))
      await expect(companionsDone).resolves.toBe(false)
      await Promise.resolve()
      await Promise.resolve()
      companionsChecked.mockRestore()
      let openedOnFreshProfile = false
      await retireAgentSessionRecordStore(async (opened) => {
        openedOnFreshProfile = opened !== null
        await opened?.journalDatabase.close()
      })
      expect(openedOnFreshProfile).toBe(false)
      expect(existsSync(journalDomainDatabasePath(profile.directory))).toBe(false)
      expect(existsSync(filename)).toBe(false)
    })
  }
  await withProfile(async (filename) => {
    // A leftover legacy companion file alone still opens the store so retirement can report it.
    writeFileSync(`${filename}-wal`, '')
    const events: LegacyJournalRetirementEvent[] = []
    setLegacyJournalRetirementHost({ report: async (event) => events.push(event) > 0 })
    chatJournalHostServing()
    await vi.waitFor(() => expect(events).toHaveLength(1), { timeout: 10_000 })
    expect(events).toMatchObject([{ outcome: 'deferred', defer: 'leftover_files' }])
  })
  for (const serve of hosts) {
    await withProfile(async (filename) => {
      await initializeJournalDomainDatabase(profile.directory)
      const events: LegacyJournalRetirementEvent[] = []
      setLegacyJournalRetirementHost({ report: async (event) => events.push(event) > 0 })
      await serve()
      await vi.waitFor(() => expect(events).toHaveLength(1), { timeout: 10_000 })
      expect(events).toMatchObject([{ outcome: 'absent', defer: 'none' }])
      expect(existsSync(filename)).toBe(false)
    })
  }
  await withProfile(async (filename) => {
    openJournalDatabase(filename).db.close()
    await initializeJournalDomainDatabase(profile.directory)
    const events: LegacyJournalRetirementEvent[] = []
    setLegacyJournalRetirementHost({ report: async (event) => events.push(event) > 0 })
    chatJournalHostServing()
    await vi.waitFor(() => expect(events).toHaveLength(1), { timeout: 10_000 })
    expect(events).toMatchObject([{ outcome: 'deferred', defer: 'same_version' }])
    expect(existsSync(filename)).toBe(true)
  })

  const shutdownRoot = mkdtempSync(join(tmpdir(), 'orca-old-history-shutdown-'))
  profile.directory = shutdownRoot
  try {
    markHostShuttingDown()
    for (const serve of hosts) {
      await serve()
    }
    let openedOnShutdown = false
    await retireAgentSessionRecordStore(async (opened) => {
      openedOnShutdown = opened !== null
      await opened?.journalDatabase.close()
    })
    expect(openedOnShutdown).toBe(false)
    expect(existsSync(journalDatabasePath(shutdownRoot))).toBe(false)
  } finally {
    rmSync(shutdownRoot, { recursive: true, force: true })
  }
})
