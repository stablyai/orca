import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import { writeFileAtomically } from '../../../filesystem/atomic-file-publication'
import { migrateLegacySharedAuthToPerAccountHome } from './legacy-shared-auth-migration'
import { normalizeCodexRuntimeSelection } from '../../account-management/runtime-selection'
import { getSystemCodexHomePath } from '../../../codex/configuration/homes/codex-home-paths'
import { CodexRuntimeHomePaths } from '../runtime-home-service-paths'
import {
  legacySessionPassDue,
  parseLegacyHistoryState,
  recordLegacySessionPassFailure,
  settleLegacyHistoryImport,
  type LegacyHistoryState
} from './legacy-history-migration'
import { runLegacySessionMigrationInWorker } from './codex-legacy-sessions-worker-client'
import type { LegacySessionMigrationInput } from './legacy-session-copy'

type LegacyMigrationMarker = { completedAt: number; migratedHomeCount: number }

export abstract class CodexRuntimeHomeLegacyMigration extends CodexRuntimeHomePaths {
  protected safeMigrateLegacySharedAuth(): void {
    const settings = this.store.getSettings()
    try {
      migrateLegacySharedAuthToPerAccountHome({
        activeHostAccountId: normalizeCodexRuntimeSelection(settings).host,
        hostAccounts: settings.codexManagedAccounts.filter(
          (account) => !this.getWslManagedHomePath(account)
        ),
        managedAccountsRoot: this.getManagedAccountsRoot(),
        metadataDir: this.getRuntimeMetadataDir(),
        sharedRuntimeHome: this.getRuntimeHomePath(),
        systemCodexHome: getSystemCodexHomePath()
      })
    } catch (error) {
      // Leave completion unmarked on inconclusive results so the next startup can retry.
      console.warn('[codex-runtime-home] Failed to migrate legacy shared Codex auth:', error)
    }
  }

  protected safeMigrateLegacyManagedState(): void {
    try {
      this.migrateLegacyManagedStateIfNeeded()
    } catch (error) {
      console.warn('[codex-runtime-home] Failed to migrate legacy managed Codex state:', error)
    }
  }

  protected safeMigrateLegacyActiveHomePointer(): void {
    try {
      const activeHomePath = this.getLegacyHostActiveHomePath()
      if (!this.legacyActiveHomePathExists(activeHomePath)) {
        return
      }
      this.repointLegacyActiveHomePointer(activeHomePath, this.getRuntimeHomePath())
    } catch (error) {
      console.warn('[codex-runtime-home] Failed to migrate legacy active Codex home:', error)
    }
  }

  protected migrateLegacyManagedStateIfNeeded(): void {
    const historyStatePath = join(this.getRuntimeMetadataDir(), 'migration-v1-history.json')
    const migrationMarkerPath = this.getMigrationMarkerPath()
    const migrated = existsSync(migrationMarkerPath)
    // Migrated by an older build, which merged the account histories itself.
    if (migrated && !existsSync(historyStatePath)) {
      return
    }
    let state: LegacyHistoryState = {}
    try {
      state = parseLegacyHistoryState(readFileSync(historyStatePath, 'utf-8'))
    } catch {
      // Absent or unreadable: nothing recorded yet.
    }
    const accountsRoot = this.getManagedAccountsRoot()
    const runtimeHomePath = this.getRuntimeHomePath()
    const runtimeHistoryPath = join(runtimeHomePath, 'history.jsonl')
    const startHistoryImport = (): void => {
      // Independent of the session copies, so one that fails can't hold the import back.
      void settleLegacyHistoryImport({
        accountsRoot,
        runtimeHistoryPath,
        statePath: historyStatePath
      })
    }
    if (!migrated && legacySessionPassDue(state)) {
      this.startLegacySessionMigration(
        {
          accountsRoot,
          runtimeHomePath,
          historyStatePath,
          migrationMarkerPath,
          diagnosticsPath: this.getMigrationDiagnosticsPath()
        },
        state,
        startHistoryImport
      )
      return
    }
    startHistoryImport()
  }

  /**
   * Runs the legacy session copy off main in a heavy worker, then writes the marker. Launches
   * await `pendingLegacySessionMigration` only while it runs so no pane opens missing old sessions.
   */
  protected startLegacySessionMigration(
    paths: {
      accountsRoot: string
      runtimeHomePath: string
      historyStatePath: string
      migrationMarkerPath: string
      diagnosticsPath: string
    },
    state: LegacyHistoryState,
    onSettled: () => void
  ): void {
    let managedHomes: string[]
    try {
      managedHomes = this.getLegacyManagedHomes()
    } catch (error) {
      this.recordLegacySessionMigrationFailure(paths.historyStatePath, state, error)
      onSettled()
      return
    }
    const homesWithSessions = managedHomes.filter((home) => existsSync(join(home, 'sessions')))
    if (homesWithSessions.length === 0) {
      try {
        this.markLegacySessionMigrationDone(
          paths.historyStatePath,
          paths.migrationMarkerPath,
          state,
          managedHomes.length
        )
      } catch (error) {
        this.recordLegacySessionMigrationFailure(paths.historyStatePath, state, error)
      }
      onSettled()
      return
    }
    const input: LegacySessionMigrationInput = {
      managedAccountsRoot: paths.accountsRoot,
      managedHomes: homesWithSessions,
      runtimeHomePath: paths.runtimeHomePath,
      diagnosticsPath: paths.diagnosticsPath
    }
    let migration: Promise<void> | null = null
    migration = (async () => {
      try {
        await runLegacySessionMigrationInWorker(input)
        this.markLegacySessionMigrationDone(
          paths.historyStatePath,
          paths.migrationMarkerPath,
          state,
          managedHomes.length
        )
      } catch (error) {
        this.recordLegacySessionMigrationFailure(paths.historyStatePath, state, error)
      } finally {
        if (this.pendingLegacySessionMigration === migration) {
          this.pendingLegacySessionMigration = null
        }
        onSettled()
      }
    })()
    this.pendingLegacySessionMigration = migration
  }

  protected markLegacySessionMigrationDone(
    historyStatePath: string,
    migrationMarkerPath: string,
    state: LegacyHistoryState,
    migratedHomeCount: number
  ): void {
    // Present from here on: later launches owe the import until it settles.
    this.writeMigrationRecord(historyStatePath, state)
    this.writeMigrationRecord(migrationMarkerPath, {
      completedAt: Date.now(),
      migratedHomeCount
    })
  }

  protected recordLegacySessionMigrationFailure(
    historyStatePath: string,
    state: LegacyHistoryState,
    error: unknown
  ): void {
    console.warn('[codex-runtime-home] Failed to migrate legacy managed Codex state:', error)
    try {
      this.writeMigrationRecord(historyStatePath, recordLegacySessionPassFailure(state))
    } catch (writeError) {
      console.warn(
        '[codex-runtime-home] Failed to record legacy Codex migration failure:',
        writeError
      )
    }
  }

  waitForLegacySessionMigration(): Promise<void> {
    return this.pendingLegacySessionMigration ?? Promise.resolve()
  }

  protected async runAfterLegacySessionMigration<T>(run: () => Promise<T> | T): Promise<T> {
    if (this.pendingLegacySessionMigration) {
      await this.pendingLegacySessionMigration
    }
    return await run()
  }

  protected findManagedHostHome(home: string): string | undefined {
    const key = normalizeRuntimePathForComparison(home)
    return this.getManagedHostAccountHomesForSessionDiscovery().find(
      (candidate) => normalizeRuntimePathForComparison(candidate) === key
    )
  }

  protected runAfterLegacyMigrationIfStillManaged(
    accountHome: string,
    run: () => Promise<void>
  ): Promise<void> {
    if (!this.pendingLegacySessionMigration) {
      return run()
    }
    return this.runAfterLegacySessionMigration(() =>
      this.findManagedHostHome(accountHome) ? run() : Promise.resolve()
    )
  }

  protected writeMigrationRecord(
    path: string,
    record: LegacyHistoryState | LegacyMigrationMarker
  ): void {
    writeFileAtomically(path, `${JSON.stringify(record)}\n`)
  }

  protected getLegacyManagedHomes(): string[] {
    const managedAccountsRoot = this.getManagedAccountsRoot()
    if (!existsSync(managedAccountsRoot)) {
      return []
    }

    const accountEntries = readdirSync(managedAccountsRoot, { withFileTypes: true })
    const managedHomes: string[] = []
    for (const entry of accountEntries) {
      if (!entry.isDirectory()) {
        continue
      }
      const managedHomePath = join(managedAccountsRoot, entry.name, 'home')
      if (existsSync(join(managedHomePath, '.orca-managed-home'))) {
        managedHomes.push(managedHomePath)
      }
    }
    return managedHomes.sort()
  }
}
