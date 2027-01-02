import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { installFakeAppEnvironment } from '../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { listEnabledWorkspaceCleanupRules } from '../workspaces/cleanup/workspace-cleanup-enabled-rules'
import type { Store } from './loading-store/store'
import { StoreRuntimeState } from './loading-store/store-runtime-state'
import { keepBotWorkspacesCleanupOffForExistingProfiles } from './loading-store/profile-loading/bot-workspaces-cleanup-cohort'
import { ProfileLoadFindings } from './loading-store/profile-loading/profile-load-findings'
import { LoadedCohortMigrationOperations } from './loading-store/profile-loading/loaded-cohort-migrations'
import { LoadedStateParsingOperations } from './loading-store/profile-loading/loaded-state-parsing'
import {
  closeTestStores,
  createStore,
  dataFile,
  makeRepo,
  readPersistedState,
  readPersistedStateJson,
  testState,
  writeDataFile,
  writePersistedStateJson
} from './persistence-test-harness'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: { isEncryptionAvailable: () => false }
}))

const legacyFiveRules = {
  merged: { enabled: true },
  unchanged: { enabled: true, afterDays: 4 },
  inactive: { enabled: true, afterDays: 14, action: 'delete' },
  automationRuns: { enabled: true },
  orchestrationWorkers: { enabled: false },
  keepWhen: 'any-local-files'
} as const

const legacyProfile = (settings: Record<string, unknown>) => ({
  schemaVersion: 1,
  repos: [],
  worktreeMeta: {},
  settings,
  ui: {},
  githubCache: { pr: {}, issue: {} },
  workspaceSession: {}
})

function resetTestDir(): void {
  rmSync(testState.dir, { recursive: true, force: true })
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-bot-cleanup-cohort-'))
  installFakeAppEnvironment({ getPath: () => testState.dir })
}

function reloadSavedStateForDirtyCheck() {
  const runtime = new StoreRuntimeState({ dataFile: dataFile() })
  const loader = new LoadedStateParsingOperations(
    runtime,
    new LoadedCohortMigrationOperations(runtime)
  )
  const state = loader.loadFromAuthority(readPersistedStateJson())
  return { state, loadNeedsSave: runtime.load.needsSave }
}

describe('bot workspaces cleanup existing-profile cohort', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-bot-cleanup-cohort-'))
    installFakeAppEnvironment({ getPath: () => testState.dir })
  })

  afterEach(async () => {
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  it('keeps botWorkspaces cleanup off on pre-rule JSON and SQLite profiles and does not schedule bot cleanup', async () => {
    const repo = makeRepo({ id: 'repo-legacy-cleanup', path: '/tmp/repo-legacy-cleanup' })
    for (const write of [
      () => writeDataFile({ ...legacyProfile({ theme: 'dark' }), repos: [repo] }),
      () =>
        writePersistedStateJson(
          dataFile(),
          JSON.stringify({ ...legacyProfile({ theme: 'dark' }), repos: [repo] })
        )
    ]) {
      resetTestDir()
      write()

      const store = createStore()
      expect(store.getSettings().workspaceCleanupPolicy?.botWorkspaces.enabled).toBe(false)
      expect(store.getSettings().cleanUpWorkspacesWithOpenBotItems).toBe(false)
      expect(listEnabledWorkspaceCleanupRules(store).size).toBe(0)
      await store.flushAsync()
      await closeTestStores()

      expect(readPersistedState().settings.workspaceCleanupPolicy?.botWorkspaces.enabled).toBe(
        false
      )
      const reopened = createStore()
      expect(reopened.getSettings().workspaceCleanupPolicy?.botWorkspaces.enabled).toBe(false)
      expect(listEnabledWorkspaceCleanupRules(reopened).size).toBe(0)
      await reopened.flushAsync()
      await closeTestStores()
      expect(createStore().getSettings().workspaceCleanupPolicy?.botWorkspaces.enabled).toBe(false)
      await closeTestStores()
    }
  })

  it('migrates same-id cross-host twin repos independently in both orderings without dirtying reopen', async () => {
    const repoBotCleanupStates = (repos: ReturnType<Store['getRepos']>) =>
      repos.map((repo) => [
        repo.executionHostId,
        repo.workspaceCleanupPolicy?.mode === 'custom'
          ? repo.workspaceCleanupPolicy.rules.botWorkspaces.enabled
          : undefined
      ])

    for (const sshEnabled of [false, true]) {
      resetTestDir()
      const legacyLocal = {
        ...makeRepo({ id: 'repo-1', path: '/tmp/repo-1-local', executionHostId: 'local' }),
        workspaceCleanupPolicy: { mode: 'custom', rules: legacyFiveRules }
      }
      const explicitSsh = makeRepo({
        id: 'repo-1',
        path: '/tmp/repo-1-ssh',
        connectionId: 'ssh-1',
        executionHostId: 'ssh:ssh-1',
        workspaceCleanupPolicy: {
          mode: 'custom',
          rules: { ...legacyFiveRules, botWorkspaces: { enabled: sshEnabled } }
        }
      })

      writePersistedStateJson(
        dataFile(),
        JSON.stringify({
          ...legacyProfile({
            workspaceCleanupPolicy: { ...legacyFiveRules, botWorkspaces: { enabled: false } }
          }),
          repos: [legacyLocal, explicitSsh]
        })
      )

      const store = createStore()
      expect(repoBotCleanupStates(store.getRepos())).toEqual([
        ['local', false],
        ['ssh:ssh-1', sshEnabled]
      ])
      expect(
        [...listEnabledWorkspaceCleanupRules(store)].filter((rule) =>
          rule.includes(':botWorkspaces:')
        )
      ).toEqual([])
      await store.flushAsync()
      await closeTestStores()

      const persisted = readPersistedState()
      expect(repoBotCleanupStates(persisted.repos)).toEqual([
        ['local', false],
        ['ssh:ssh-1', sshEnabled]
      ])

      const cohortRuntime = { load: new ProfileLoadFindings() }
      const secondPass = keepBotWorkspacesCleanupOffForExistingProfiles(
        persisted,
        persisted,
        cohortRuntime
      )
      expect(cohortRuntime.load.needsSave).toBe(false)
      expect(secondPass).toBe(persisted)
      expect(secondPass.repos).toBe(persisted.repos)

      const secondLoad = reloadSavedStateForDirtyCheck()
      expect(secondLoad.loadNeedsSave).toBe(false)

      const reopened = createStore()
      expect(repoBotCleanupStates(reopened.getRepos())).toEqual([
        ['local', false],
        ['ssh:ssh-1', sshEnabled]
      ])
      await closeTestStores()
    }

    // Reverse order: earlier explicit local opt-in + later legacy SSH twin.
    resetTestDir()
    const explicitLocal = makeRepo({
      id: 'repo-1',
      path: '/tmp/repo-1-local',
      executionHostId: 'local',
      workspaceCleanupPolicy: {
        mode: 'custom',
        rules: { ...legacyFiveRules, botWorkspaces: { enabled: true } }
      }
    })
    const legacySsh = {
      ...makeRepo({
        id: 'repo-1',
        path: '/tmp/repo-1-ssh',
        connectionId: 'ssh-1',
        executionHostId: 'ssh:ssh-1'
      }),
      workspaceCleanupPolicy: { mode: 'custom', rules: legacyFiveRules }
    }

    writePersistedStateJson(
      dataFile(),
      JSON.stringify({
        ...legacyProfile({
          workspaceCleanupPolicy: { ...legacyFiveRules, botWorkspaces: { enabled: false } }
        }),
        repos: [explicitLocal, legacySsh]
      })
    )

    const store = createStore()
    expect(repoBotCleanupStates(store.getRepos())).toEqual([
      ['local', true],
      ['ssh:ssh-1', false]
    ])
    expect(
      [...listEnabledWorkspaceCleanupRules(store)].filter((rule) =>
        rule.includes(':botWorkspaces:')
      )
    ).toEqual(['repo-1:botWorkspaces:{"enabled":true}:any-local-files'])
    await store.flushAsync()
    await closeTestStores()

    const persisted = readPersistedState()
    const cohortRuntime = { load: new ProfileLoadFindings() }
    const secondPass = keepBotWorkspacesCleanupOffForExistingProfiles(
      persisted,
      persisted,
      cohortRuntime
    )
    expect(cohortRuntime.load.needsSave).toBe(false)
    expect(secondPass).toBe(persisted)
    expect(secondPass.repos).toBe(persisted.repos)

    const secondLoad = reloadSavedStateForDirtyCheck()
    expect(secondLoad.loadNeedsSave).toBe(false)

    const reopened = createStore()
    expect(repoBotCleanupStates(reopened.getRepos())).toEqual([
      ['local', true],
      ['ssh:ssh-1', false]
    ])
    await closeTestStores()
  })
})
