// Guards data-loss and identity invariants for Muse AI Vault adoption, deletion, and MSP handle fallback.

import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import type * as NodeOs from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  getAppEnvironment,
  hasAppEnvironment,
  setAppEnvironment,
  type AppEnvironment
} from '#shared/app-lifecycle/app-environment'
import { managedDataAccountResumeEnv } from '#shared/agent-launch/environment/managed-data-account-resume'
import { isAgentSessionProviderHandleLink } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { deleteAiVaultSessionFile } from '../ai-vault/deletion/session-delete'
import { validateAiVaultSessionDeleteTarget } from '../ai-vault/deletion/session-delete-target'
import {
  resetAiVaultSessionSourcesForTests,
  resolveLocalAiVaultScanRoots
} from '../ai-vault/discovery/ai-vault-scan-roots'
import {
  getManagedDataAccountService,
  ManagedDataAccountService
} from '../managed-data-accounts/service'
import { adoptedTranscriptSourceObserver } from '../native-chat/agent-session-journal/history-import/adopted-transcript-source'
import { buildPtyHostEnv } from '../pty/host-env/assembly'
import { RateLimitService } from '../rate-limits/service/rate-limit-service'
import { museHookService } from './hook-service'
import { getMuseConfigPath, getMuseManagedHooksPath } from './hook-settings'
import { buildMuseSessionOpenResult } from './msp/msp-session-lifecycle'
import { museManagedAccountEnvForDataDir } from './muse-managed-account-env'
import { MUSE_TRANSCRIPT_IMPORT } from './muse-transcript-import'

const { homedirMock, fetchMuseRateLimitsMock } = vi.hoisted(() => ({
  homedirMock: vi.fn<() => string | undefined>(),
  fetchMuseRateLimitsMock: vi.fn<() => Promise<ProviderRateLimits>>()
}))

vi.mock('node:os', async () => {
  const actual = await vi.importActual<typeof NodeOs>('node:os')
  return { ...actual, homedir: () => homedirMock() ?? actual.homedir() }
})

vi.mock('../rate-limits/providers/muse/muse-usage-fetcher', () => ({
  fetchMuseRateLimits: fetchMuseRateLimitsMock
}))

const SESSION_ID = '019d8a10-0000-7000-8000-000000000001'
const FOREIGN_ID = '019d8a10-0000-7000-8000-000000000099'
const NON_UUID_ID = 'legacy-muse-session-1'
const SHARD = join('2026', '04', '14')
const TEST_NOW = 1_700_000_000_000

let root = ''

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-muse-vault-'))
  homedirMock.mockReturnValue(undefined)
  fetchMuseRateLimitsMock.mockReset()
})

afterEach(async () => {
  homedirMock.mockReturnValue(undefined)
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})

async function withIsolatedHost<T>(run: () => Promise<T>): Promise<T> {
  resetAiVaultSessionSourcesForTests()
  const fakeHome = join(root, 'home')
  const userData = join(root, 'userData')
  await mkdir(fakeHome, { recursive: true })
  await mkdir(userData, { recursive: true })
  const previousEnv: AppEnvironment | null = hasAppEnvironment() ? getAppEnvironment() : null
  const appSlot = Symbol.for('orca.host.appEnvironment')
  homedirMock.mockReturnValue(fakeHome)
  vi.stubEnv('XDG_CONFIG_HOME', join(fakeHome, '.config'))
  setAppEnvironment({
    getPath: () => userData,
    getAppPath: () => join(root, 'app'),
    getVersion: () => '0.0.0',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  })
  try {
    return await run()
  } finally {
    homedirMock.mockReturnValue(undefined)
    vi.unstubAllEnvs()
    if (previousEnv) {
      setAppEnvironment(previousEnv)
    } else {
      Reflect.set(globalThis, appSlot, null)
    }
  }
}

function retainedFrame(streamId: string, workspaceRoot: string): string {
  return JSON.stringify({
    kind: 'retained_frame',
    children: [
      {
        record_json: JSON.stringify({
          stream: { kind: 'session', id: streamId },
          payload_type: 'runtime.session.metadata',
          payload: { record: { workspace_root: workspaceRoot } }
        })
      }
    ]
  })
}

describe('Muse AI Vault adoption, deletion, and handle replacement', () => {
  it('locates UUIDv7 and fallback transcripts, rejects subagents, and preserves stream.id mismatches', async () => {
    const store = join(root, 'muse', 'sessions')
    const sessionDir = join(store, SHARD, SESSION_ID)
    const nonUuidDir = join(store, SHARD, NON_UUID_ID)
    const workspace = join(root, 'repo')
    await mkdir(sessionDir, { recursive: true })
    await mkdir(nonUuidDir, { recursive: true })
    await mkdir(workspace, { recursive: true })
    const transcript = join(sessionDir, 'session.jsonl')
    const nonUuidTranscript = join(nonUuidDir, 'session.jsonl')
    const validLine = retainedFrame(SESSION_ID, workspace)
    await writeFile(transcript, `${validLine}\n`)
    await writeFile(nonUuidTranscript, `${retainedFrame(NON_UUID_ID, workspace)}\n`)

    // Fast UUIDv7 shard hit.
    expect(
      await MUSE_TRANSCRIPT_IMPORT.findTranscript({
        providerSessionId: SESSION_ID,
        store,
        launchEnv: {},
        workspaceCwd: workspace
      })
    ).toBe(transcript)

    // Fallback scan inside store for non-UUID session IDs.
    expect(
      await MUSE_TRANSCRIPT_IMPORT.findTranscript({
        providerSessionId: NON_UUID_ID,
        store,
        launchEnv: {},
        workspaceCwd: workspace
      })
    ).toBe(nonUuidTranscript)

    expect(
      await MUSE_TRANSCRIPT_IMPORT.admitTranscriptPath({ store, transcriptPath: transcript })
    ).toBe(transcript)
    const subagentFile = join(sessionDir, 'subagents', 'child', 'session.jsonl')
    await mkdir(join(sessionDir, 'subagents', 'child'), { recursive: true })
    await writeFile(subagentFile, `${validLine}\n`)
    expect(
      await MUSE_TRANSCRIPT_IMPORT.admitTranscriptPath({ store, transcriptPath: subagentFile })
    ).toBeNull()

    const observer = adoptedTranscriptSourceObserver({
      agent: 'muse',
      filePath: transcript,
      source: { providerSessionId: SESSION_ID, workspaceCwd: workspace },
      maxSourceBytes: 64 * 1024
    })
    expect(observer.observe(validLine)).toBe(true)
    await expect(observer.validate()).resolves.toBeUndefined()

    // Foreign stream.id followed by a matching stream.id must still fail validation.
    const mismatchObserver = adoptedTranscriptSourceObserver({
      agent: 'muse',
      filePath: transcript,
      source: { providerSessionId: SESSION_ID, workspaceCwd: workspace },
      maxSourceBytes: 64 * 1024
    })
    mismatchObserver.observe(retainedFrame(FOREIGN_ID, workspace))
    mismatchObserver.observe(validLine)
    await expect(mismatchObserver.validate()).rejects.toThrow(/does not match/i)

    const otherRepo = join(root, 'other-repo')
    await mkdir(otherRepo, { recursive: true })
    const wrongFolderObserver = adoptedTranscriptSourceObserver({
      agent: 'muse',
      filePath: transcript,
      source: { providerSessionId: SESSION_ID, workspaceCwd: otherRepo },
      maxSourceBytes: 64 * 1024
    })
    wrongFolderObserver.observe(validLine)
    await expect(wrongFolderObserver.validate()).rejects.toThrow(/agent_session_identity_required/)
  })

  it('approves whole-directory deletion for a leaf Muse session and refuses date-shard parents', () => {
    const store = join(root, 'muse', 'sessions')
    const sessionDir = join(store, SHARD, SESSION_ID)
    const transcript = join(sessionDir, 'session.jsonl')

    const valid = validateAiVaultSessionDeleteTarget({
      agent: 'muse',
      filePath: transcript,
      executionHostId: 'local',
      rootOptions: { museSessionsDir: store }
    })
    expect(valid.allowed).toBe(true)
    if (valid.allowed) {
      expect(valid.removals).toEqual([{ path: sessionDir, kind: 'directory', roots: [store] }])
    }

    const shardFile = join(store, '2026', '04', '14', 'session.jsonl')
    const refusedShard = validateAiVaultSessionDeleteTarget({
      agent: 'muse',
      filePath: shardFile,
      executionHostId: 'local',
      rootOptions: { museSessionsDir: store }
    })
    expect(refusedShard).toEqual({
      allowed: false,
      agent: 'muse',
      reason: 'no-session-directory'
    })
  })

  it.skipIf(process.platform === 'win32')(
    'refuses whole-directory deletion through a symlinked Muse date shard',
    async () => {
      const store = join(root, 'muse', 'sessions')
      // A symlinked date shard (2026/04/14 -> 2027/05) must not allow deleting 2027/05/12.
      const targetMonth = join(store, '2027', '05')
      const targetDay = join(targetMonth, '12')
      await mkdir(targetDay, { recursive: true })
      await mkdir(join(store, '2026', '04'), { recursive: true })
      await symlink(targetMonth, join(store, '2026', '04', '14'))
      let removed = false
      const symlinkRes = await deleteAiVaultSessionFile(
        {
          agent: 'muse',
          filePath: join(store, '2026', '04', '14', '12', 'session.jsonl'),
          executionHostId: 'local',
          rootOptions: { museSessionsDir: store }
        },
        async () => {
          removed = true
        }
      )
      expect(removed).toBe(false)
      expect(symlinkRes).toEqual({
        outcome: 'rejected',
        agent: 'muse',
        reason: 'no-session-directory'
      })
    }
  )

  it('records replaces on restore-failed fallback and rejects mismatched resumed session ids', () => {
    const previous = {
      linkId: 'adopted-1',
      handle: { transport: 'muse-msp', agent: 'muse' as const, nativeId: SESSION_ID },
      origin: 'adopted' as const,
      mintedAtFence: 1,
      observedAt: 100
    }
    const fallback = buildMuseSessionOpenResult({
      sessionId: '019d8a10-0000-7000-8000-000000000002',
      viewCursor: 'cur-1',
      newConversation: true,
      previous,
      resumeSessionId: SESSION_ID,
      fence: 2,
      model: undefined,
      effort: undefined,
      catalog: null,
      linkId: 'link-2',
      transport: 'muse-msp'
    })
    expect(fallback.link.origin).toBe('created')
    expect(fallback.link.replaces?.reason).toBe('restore-failed')

    expect(() =>
      buildMuseSessionOpenResult({
        sessionId: FOREIGN_ID,
        viewCursor: 'cur-1',
        newConversation: false,
        previous,
        resumeSessionId: SESSION_ID,
        fence: 2,
        model: undefined,
        effort: undefined,
        catalog: null,
        linkId: 'link-3',
        transport: 'muse-msp'
      })
    ).toThrow(/different session id/i)
  })

  it.each([
    ['', undefined],
    ['x'.repeat(4097), undefined],
    ['cur-1', 'cur-1']
  ])('records a valid handle whatever view cursor Muse starts with', (viewCursor, resumeCursor) => {
    const { link } = buildMuseSessionOpenResult({
      sessionId: SESSION_ID,
      viewCursor,
      newConversation: true,
      previous: null,
      resumeSessionId: null,
      fence: 1,
      model: undefined,
      effort: undefined,
      catalog: null,
      linkId: 'link-1',
      transport: 'muse-msp'
    })
    expect(isAgentSessionProviderHandleLink(link)).toBe(true)
    expect(link.handle.resumeCursor).toBe(resumeCursor)
  })

  it('captures Muse auth.json, isolates XDG config/data without leaking META_API_KEY, and pins resume/deletion roots', async () => {
    const accountsRoot = join(root, 'managed-data-accounts')
    const stagedData = join(root, 'staged', 'data')
    const stagedConfig = join(root, 'staged', 'config')
    await mkdir(join(stagedConfig, 'muse'), { recursive: true })
    await mkdir(stagedData, { recursive: true })
    await writeFile(
      join(stagedConfig, 'muse', 'auth.json'),
      JSON.stringify({
        schema_version: 1,
        providers: { meta: { mechanism: 'oauth', access_token: 'tok-abc' } }
      })
    )

    const service = new ManagedDataAccountService(accountsRoot)
    const state = await service.add('muse', stagedData, 'Work Meta', stagedConfig)
    expect(state.accounts).toHaveLength(1)
    const account = state.accounts[0]!
    expect(account.integrations).toEqual(['meta'])

    const selectedEnv = service.environmentForAccount('muse', account.id)
    expect(selectedEnv.TBH_CREDENTIAL_BACKEND).toBe('file')
    expect(selectedEnv.META_API_KEY).toBe('')
    const captured: unknown = JSON.parse(
      await readFile(join(selectedEnv.XDG_CONFIG_HOME, 'muse', 'auth.json'), 'utf8')
    )
    expect(captured).toMatchObject({ providers: { meta: { access_token: 'tok-abc' } } })

    // Ambient META_API_KEY must stay in memory and never serialize into ORCA_DATA_ACCOUNT_ORIGINAL_ENV.
    const launchEnv: Record<string, string> = {
      XDG_CONFIG_HOME: '/orig/config',
      TBH_CREDENTIAL_BACKEND: 'keychain',
      META_API_KEY: 'sk-ambient-secret'
    }
    service.captureOriginalEnvironment(launchEnv, selectedEnv)
    expect(launchEnv.ORCA_DATA_ACCOUNT_ORIGINAL_ENV).not.toContain('sk-ambient-secret')
    Object.assign(launchEnv, selectedEnv, {
      ORCA_DATA_ACCOUNT_PROVIDER: 'muse',
      ORCA_DATA_ACCOUNT_DATA_HOME: selectedEnv.XDG_DATA_HOME,
      ORCA_DATA_ACCOUNT_STATE_HOME: selectedEnv.XDG_STATE_HOME,
      ORCA_DATA_ACCOUNT_CONFIG_HOME: selectedEnv.XDG_CONFIG_HOME
    })
    service.restoreOriginalEnvironment(launchEnv)
    expect(launchEnv.META_API_KEY).toBe('sk-ambient-secret')
    expect(launchEnv.XDG_CONFIG_HOME).toBe('/orig/config')
    expect(launchEnv.TBH_CREDENTIAL_BACKEND).toBe('keychain')
    expect(launchEnv.ORCA_DATA_ACCOUNT_CONFIG_HOME).toBeUndefined()

    // Resume pins to the owning managed Muse profile, and AI Vault deletion approves that profile's sessions dir.
    const sessionsDir = join(selectedEnv.XDG_DATA_HOME, 'muse', 'sessions')
    const transcript = join(sessionsDir, SHARD, SESSION_ID, 'session.jsonl')
    expect(managedDataAccountResumeEnv({ agent: 'muse', filePath: transcript })).toEqual({
      ORCA_DATA_ACCOUNT_ID: account.id
    })
    expect(
      managedDataAccountResumeEnv({
        agent: 'muse',
        filePath: join(root, 'system', 'muse', 'sessions', SHARD, SESSION_ID, 'session.jsonl')
      })
    ).toEqual({ ORCA_DATA_ACCOUNT_ID: 'system' })

    const del = validateAiVaultSessionDeleteTarget({
      agent: 'muse',
      filePath: transcript,
      executionHostId: 'local',
      rootOptions: { museAccountSessionsDirs: [sessionsDir] }
    })
    expect(del.allowed).toBe(true)

    // Malformed Muse auth.json must be rejected without registering a profile.
    await writeFile(
      join(stagedConfig, 'muse', 'auth.json'),
      JSON.stringify({ schema_version: 1, providers: {} })
    )
    await expect(service.add('muse', stagedData, 'Bad', stagedConfig)).rejects.toThrow(
      /did not save supported credentials/i
    )
    expect(service.list('muse').accounts).toHaveLength(1)

    // A missing directory on an unrelated profile must not degrade Profile A, and a missing Profile A must throw.
    await writeFile(
      join(stagedConfig, 'muse', 'auth.json'),
      JSON.stringify({ schema_version: 1, providers: { meta: { api_key: 'sk-b' } } })
    )
    const withSecond = await service.add('muse', stagedData, 'Personal Meta', stagedConfig)
    const second = withSecond.accounts.find((entry) => entry.id !== account.id)!
    await rm(join(accountsRoot, 'muse', second.id), { recursive: true, force: true })
    expect(
      museManagedAccountEnvForDataDir(selectedEnv.XDG_DATA_HOME, { root: accountsRoot, service })
    ).toEqual(selectedEnv)
    expect(() =>
      museManagedAccountEnvForDataDir(join(accountsRoot, 'muse', second.id, 'data'), {
        root: accountsRoot,
        service
      })
    ).toThrow()
    expect(
      museManagedAccountEnvForDataDir(join(root, 'system-home'), { root: accountsRoot, service })
    ).toEqual({})
  })
})

describe('Muse managed accounts: hooks, broken profiles, and usage switch', () => {
  it('installs and removes Muse terminal hooks in managed account config dirs only when hooks are enabled', () =>
    withIsolatedHost(async () => {
      const stagedData = join(root, 'staged', 'data')
      const stagedConfig = join(root, 'staged', 'config')
      await mkdir(join(stagedConfig, 'muse'), { recursive: true })
      await mkdir(stagedData, { recursive: true })
      await writeFile(
        join(stagedConfig, 'muse', 'auth.json'),
        JSON.stringify({
          schema_version: 1,
          providers: { meta: { mechanism: 'oauth', access_token: 'tok-hooks' } }
        })
      )

      const service = getManagedDataAccountService()
      const state = await service.add('muse', stagedData, 'Work Meta', stagedConfig)
      const account = state.accounts[0]!
      const profileEnv = service.environmentForAccount('muse', account.id)
      const profileSettingsPath = join(profileEnv.XDG_CONFIG_HOME, 'muse', 'settings.json')

      // Disabled hooks must not write into the managed profile.
      await buildPtyHostEnv(
        'muse-hooks-off',
        {},
        {
          isPackaged: false,
          userDataPath: join(root, 'userData'),
          selectedCodexHomePath: null,
          launchAgent: 'muse',
          agentStatusHooksEnabled: false
        }
      )
      expect(existsSync(profileSettingsPath)).toBe(false)

      // Launching a managed Muse terminal with hooks enabled installs hooks into its XDG_CONFIG_HOME.
      const launchEnv = await buildPtyHostEnv(
        'muse-hooks-on',
        {},
        {
          isPackaged: false,
          userDataPath: join(root, 'userData'),
          selectedCodexHomePath: null,
          launchAgent: 'muse',
          agentStatusHooksEnabled: true
        }
      )
      expect(launchEnv.XDG_CONFIG_HOME).toBe(profileEnv.XDG_CONFIG_HOME)
      expect(existsSync(profileSettingsPath)).toBe(true)
      const installedSettings = JSON.parse(await readFile(profileSettingsPath, 'utf8'))
      expect(installedSettings.managed_hooks_path).toBe(getMuseManagedHooksPath())
      expect(installedSettings.managed_hooks_env_vars).toContain('ORCA_PANE_KEY')

      // Even if the default settings.json is malformed, remove() still cleans up managed profiles.
      const defaultSettingsPath = getMuseConfigPath()
      await mkdir(join(root, 'home', '.config', 'muse'), { recursive: true })
      await writeFile(defaultSettingsPath, '{"broken":')
      expect(museHookService.remove().state).toBe('error')
      const afterRemove = JSON.parse(await readFile(profileSettingsPath, 'utf8'))
      expect(afterRemove.managed_hooks_path).toBeUndefined()
    }))

  it('keeps healthy managed Muse accounts scannable and deletable when another registered profile dir is missing', () =>
    withIsolatedHost(async () => {
      const stagedData = join(root, 'staged', 'data')
      const stagedConfig = join(root, 'staged', 'config')
      await mkdir(join(stagedConfig, 'muse'), { recursive: true })
      await mkdir(stagedData, { recursive: true })
      await writeFile(
        join(stagedConfig, 'muse', 'auth.json'),
        JSON.stringify({
          schema_version: 1,
          providers: { meta: { mechanism: 'oauth', access_token: 'tok-a' } }
        })
      )

      const service = getManagedDataAccountService()
      const firstState = await service.add('muse', stagedData, 'Healthy Meta', stagedConfig)
      const healthy = firstState.accounts[0]!
      const healthyEnv = service.environmentForAccount('muse', healthy.id)
      const healthySessionsDir = join(healthyEnv.XDG_DATA_HOME, 'muse', 'sessions')
      const healthyTranscript = join(healthySessionsDir, SHARD, SESSION_ID, 'session.jsonl')

      await writeFile(
        join(stagedConfig, 'muse', 'auth.json'),
        JSON.stringify({
          schema_version: 1,
          providers: { meta: { api_key: 'sk-b' } }
        })
      )
      const secondState = await service.add('muse', stagedData, 'Missing Meta', stagedConfig)
      const missing = secondState.accounts.find((entry) => entry.id !== healthy.id)!
      const missingDir = join(root, 'userData', 'managed-data-accounts', 'muse', missing.id)
      const missingTranscript = join(
        missingDir,
        'data',
        'muse',
        'sessions',
        SHARD,
        FOREIGN_ID,
        'session.jsonl'
      )
      await rm(missingDir, { recursive: true, force: true })

      const { roots } = await resolveLocalAiVaultScanRoots()
      expect(roots.museAccountSessionsDirs).toContain(healthySessionsDir)

      // Without explicit rootOptions, deletion reads managed roots from disk and must still allow the healthy profile.
      const healthyDelete = validateAiVaultSessionDeleteTarget({
        agent: 'muse',
        filePath: healthyTranscript,
        executionHostId: 'local'
      })
      expect(healthyDelete.allowed).toBe(true)

      const missingDelete = validateAiVaultSessionDeleteTarget({
        agent: 'muse',
        filePath: missingTranscript,
        executionHostId: 'local'
      })
      expect(missingDelete).toEqual({
        allowed: false,
        agent: 'muse',
        reason: 'path-outside-known-roots'
      })
    }))

  it('clears previous Muse usage and discards superseded in-flight reads on account switch', () =>
    withIsolatedHost(async () => {
      const stagedData = join(root, 'staged', 'data')
      const stagedConfig = join(root, 'staged', 'config')
      await mkdir(join(stagedConfig, 'muse'), { recursive: true })
      await mkdir(stagedData, { recursive: true })
      await writeFile(
        join(stagedConfig, 'muse', 'auth.json'),
        JSON.stringify({
          schema_version: 1,
          providers: { meta: { mechanism: 'oauth', access_token: 'tok-a' } }
        })
      )

      const service = getManagedDataAccountService()
      const stateA = await service.add('muse', stagedData, 'Account A', stagedConfig)
      const accountA = stateA.accounts[0]!
      await writeFile(
        join(stagedConfig, 'muse', 'auth.json'),
        JSON.stringify({
          schema_version: 1,
          providers: { meta: { mechanism: 'oauth', access_token: 'tok-b' } }
        })
      )
      const stateB = await service.add('muse', stagedData, 'Account B', stagedConfig)
      const accountB = stateB.accounts.find((entry) => entry.id !== accountA.id)!
      await service.select('muse', accountA.id)

      const rateLimits = new RateLimitService()
      rateLimits.setProviderUsagePolicyResolver((provider) =>
        provider === 'muse' ? 'enabled' : 'disabled'
      )
      vi.useFakeTimers()
      vi.setSystemTime(TEST_NOW)
      const resetsAt = TEST_NOW + 3_600_000
      fetchMuseRateLimitsMock.mockResolvedValueOnce({
        provider: 'muse',
        session: null,
        weekly: { usedPercent: 72, windowMinutes: 10080, resetsAt, resetDescription: null },
        updatedAt: TEST_NOW,
        error: null,
        status: 'ok',
        usageMetadata: { authProvenance: 'account-a' }
      })
      rateLimits.start({ fetchImmediately: false })
      try {
        await rateLimits.refresh()
        expect((await rateLimits.getState()).muse?.weekly?.usedPercent).toBe(72)

        // Hold Account B's fetch pending so we can verify old usage clears immediately on switch.
        const pendingB = Promise.withResolvers<ProviderRateLimits>()
        const bFetchStarted = Promise.withResolvers<void>()
        fetchMuseRateLimitsMock.mockImplementationOnce(() => {
          bFetchStarted.resolve()
          return pendingB.promise
        })

        await service.select('muse', accountB.id)
        await bFetchStarted.promise
        const duringSwitch = await rateLimits.getState()
        expect(duringSwitch.muse?.weekly).toBeNull()
        expect(duringSwitch.muse?.status).toBe('fetching')

        // Even when Account B's fetch settles with an error, Account A's 72% must not return.
        const bErrorPublished = Promise.withResolvers<void>()
        const unsubscribeError = rateLimits.onStateChange((next) => {
          if (next.rateLimits.muse?.status === 'error') {
            bErrorPublished.resolve()
          }
        })
        pendingB.resolve({
          provider: 'muse',
          session: null,
          weekly: null,
          updatedAt: TEST_NOW,
          error: 'Muse usage is unavailable. The Muse allowance request failed.',
          status: 'error',
          usageMetadata: { source: 'cli', attemptedSources: ['cli'], failureKind: 'server' }
        })
        await bErrorPublished.promise
        unsubscribeError()
        expect((await rateLimits.getState()).muse?.weekly).toBeNull()

        // An in-flight fetch started under Account B must be discarded if the user switches back to A.
        const staleInFlightB = Promise.withResolvers<ProviderRateLimits>()
        const staleFetchStarted = Promise.withResolvers<void>()
        const freshAPublished = Promise.withResolvers<void>()
        fetchMuseRateLimitsMock.mockImplementationOnce(() => {
          staleFetchStarted.resolve()
          return staleInFlightB.promise
        })
        const refreshPromise = rateLimits.refresh()
        await staleFetchStarted.promise

        fetchMuseRateLimitsMock.mockResolvedValueOnce({
          provider: 'muse',
          session: null,
          weekly: { usedPercent: 18, windowMinutes: 10080, resetsAt, resetDescription: null },
          updatedAt: TEST_NOW,
          error: null,
          status: 'ok',
          usageMetadata: { authProvenance: 'account-a' }
        })
        const unsubscribeA = rateLimits.onStateChange((next) => {
          if (next.rateLimits.muse?.weekly?.usedPercent === 18) {
            freshAPublished.resolve()
          }
        })
        await service.select('muse', accountA.id)
        staleInFlightB.resolve({
          provider: 'muse',
          session: null,
          weekly: { usedPercent: 99, windowMinutes: 10080, resetsAt, resetDescription: null },
          updatedAt: TEST_NOW,
          error: null,
          status: 'ok',
          usageMetadata: { authProvenance: 'account-b' }
        })
        await refreshPromise
        await freshAPublished.promise
        unsubscribeA()
        expect((await rateLimits.getState()).muse?.weekly?.usedPercent).toBe(18)
      } finally {
        rateLimits.stop()
        vi.useRealTimers()
      }
    }))
})
