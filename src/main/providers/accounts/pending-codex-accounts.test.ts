import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CodexManagedAccount } from '../../../shared/agent-accounts/managed-account-types'
import {
  assertPendingCodexLoginMatches,
  CODEX_ACCOUNT_NEEDS_SIGN_IN_MESSAGE,
  isPendingManagedAccount,
  PendingAccountSignInError
} from '../../../shared/agent-accounts/pending-managed-account'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { CodexAccountIdentity } from '../../codex-accounts/credentials/codex-account-identity'
import {
  isCodexHomeAuthReadyForLaunch,
  waitForManagedCodexAuthReady
} from '../../codex-accounts/credentials/managed-codex-auth-readiness'
import { CodexManagedHomeLifecycle } from '../../codex-accounts/managed-homes/codex-managed-home-lifecycle'
import { CodexManagedHomePath } from '../../codex-accounts/managed-homes/codex-managed-home-path'
import { CodexAccountRegistration } from '../../codex-accounts/account-management/codex-account-registration'
import { CodexAccountSelection } from '../../codex-accounts/account-management/codex-account-selection'
import { resolveCodexHomeAfterManagedAuthReadiness } from '../../ipc/pty/host-env/codex-home'
import { resolveInactiveCodexAccounts } from '../../rate-limits/inactive-codex-accounts'
import { providerLiveUsageAccounts } from './provider-live-usage-accounts'

const tempDirs: string[] = []
const makeTempDir = (prefix: string) => {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

const makeCodexAuth = (email: string, ws?: string, prov?: string, label?: string) => {
  const b64 = (obj: object) => Buffer.from(JSON.stringify(obj)).toString('base64url')
  const idToken = `${b64({ alg: 'none', typ: 'JWT' })}.${b64({
    email,
    'https://api.openai.com/auth': {
      ...(prov ? { chatgpt_account_id: prov } : {}),
      ...(ws ? { workspace_account_id: ws } : {}),
      ...(label ? { workspace_name: label } : {})
    }
  })}.sig`
  return JSON.stringify({
    auth_mode: 'chatgpt',
    tokens: {
      access_token: 'fake-access',
      refresh_token: 'fake-refresh',
      id_token: idToken,
      ...(prov ? { account_id: prov } : {})
    }
  })
}

const isSignInErr = (code: 'identityMismatch' | 'unverified', text?: string) => (err: unknown) =>
  err instanceof PendingAccountSignInError &&
  err.errorCode === code &&
  (!text || err.message.includes(text))

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('Pending Codex accounts', () => {
  async function setupCodex() {
    const accountsRoot = join(makeTempDir('orca-pending-codex-'), 'codex-accounts')
    mkdirSync(accountsRoot, { recursive: true })
    const managedHomePaths = new CodexManagedHomePath()
    vi.spyOn(managedHomePaths, 'getRoot').mockReturnValue(accountsRoot)
    const managedHomes = new CodexManagedHomeLifecycle(managedHomePaths)
    const [homeA, homeB, homeReal] = await Promise.all([
      managedHomes.create('codex-pending-a'),
      managedHomes.create('codex-pending-b'),
      managedHomes.create('codex-real-1')
    ])
    writeFileSync(
      join(homeReal.managedHomePath, 'auth.json'),
      makeCodexAuth('existing@example.test', 'ws-real', 'prov-real', 'Real WS')
    )
    const mk = (
      id: string,
      ws: string,
      prov: string,
      home: string,
      pending: boolean
    ): CodexManagedAccount => ({
      id,
      email: pending ? 'alex@example.test' : 'existing@example.test',
      workspaceAccountId: ws,
      providerAccountId: prov,
      workspaceLabel: ws,
      managedHomePath: home,
      managedHomeRuntime: 'host',
      createdAt: pending ? 200 : 50,
      updatedAt: pending ? 200 : 50,
      lastAuthenticatedAt: pending ? 0 : 50,
      ...(pending ? { signedOutAt: 200 } : {})
    })
    const [pendingA, pendingB, real] = [
      mk('codex-pending-a', 'ws-a', 'prov-a', homeA.managedHomePath, true),
      mk('codex-pending-b', 'ws-b', 'prov-b', homeB.managedHomePath, true),
      mk('codex-real-1', 'ws-real', 'prov-real', homeReal.managedHomePath, false)
    ]
    let settings = {
      codexManagedAccounts: [pendingA, pendingB, real],
      activeCodexManagedAccountId: null as string | null,
      activeCodexManagedAccountIdsByRuntime: { host: null as string | null, wsl: {} },
      managedAccountDisplayNames: { codex: { 'codex-pending-a': 'Alex Codex A' } }
    } as unknown as GlobalSettings
    const store = {
      getSettings: () => settings,
      updateSettings: (patch: Partial<GlobalSettings>) => {
        settings = { ...settings, ...patch }
      }
    }
    const identity = new CodexAccountIdentity((path, id) => managedHomePaths.assert(path, id))
    const [syncAllSpy, refreshQuotaSpy, evictCacheSpy, clearLastWrittenSpy] = [
      vi.fn(async () => {}),
      vi.fn(async () => {}),
      vi.fn(),
      vi.fn()
    ]
    const sharedDeps = {
      store: store as never,
      rateLimits: {
        refreshForCodexAccountChange: refreshQuotaSpy,
        evictInactiveCodexCache: evictCacheSpy,
        deleteAccountReadings: vi.fn()
      } as never,
      runtimeHome: {
        syncForCurrentSelection: vi.fn(),
        clearLastWrittenAuthJson: clearLastWrittenSpy
      } as never,
      configMirror: {
        safeSyncToManagedHomes: syncAllSpy,
        safeSyncIntoManagedHome: vi.fn(async () => {}),
        readForManagedHome: vi.fn(async () => null),
        assertOAuthAccountAddAllowed: vi.fn()
      } as never
    }
    const selection = new CodexAccountSelection({
      ...sharedDeps,
      lifecycle: {},
      resolveSystemDefault: async () => ({
        hasAuth: true,
        authKind: 'oauth',
        email: 'alex@example.test',
        providerAccountId: 'prov-a',
        workspaceLabel: 'WS A'
      }),
      readIdentityFromHostHome: (path, id, validate) =>
        identity.readFromTrustedHome(managedHomePaths.assert(path, id) as string, validate),
      removeManagedHome: managedHomes.safeRemove.bind(managedHomes),
      discardResetAttempts: async () => {}
    })
    const registration = new CodexAccountRegistration({
      ...sharedDeps,
      readIdentityFromHome: identity.readFromHome.bind(identity),
      selection,
      managedHomePaths,
      managedHomes,
      login: async () => {}
    })
    return {
      selection,
      registration,
      pendingA,
      pendingB,
      real,
      syncAllSpy,
      refreshQuotaSpy,
      evictCacheSpy,
      clearLastWrittenSpy,
      getSettings: () => settings
    }
  }

  it('guards list repair, select, pinned launch, readiness and inactive usage while pending', async () => {
    const h = await setupCodex()
    writeFileSync(
      join(h.pendingA.managedHomePath, 'auth.json'),
      makeCodexAuth('hijack@example.test', 'ws-hijack', 'prov-hijack')
    )
    const rowA = (await h.selection.list()).accounts.find((a) => a.id === h.pendingA.id)!
    expect(rowA).toMatchObject({
      needsSignIn: true,
      email: 'alex@example.test',
      workspaceAccountId: 'ws-a'
    })
    await expect(h.selection.select(h.pendingA.id)).rejects.toThrow(
      CODEX_ACCOUNT_NEEDS_SIGN_IN_MESSAGE
    )
    const readinessArgs = {
      codexHomePath: h.pendingA.managedHomePath,
      settings: h.getSettings(),
      target: { runtime: 'host' as const }
    }
    expect(isCodexHomeAuthReadyForLaunch(readinessArgs)).toBe(false)
    expect(await waitForManagedCodexAuthReady(readinessArgs)).toBe(false)
    expect(() =>
      assertPendingCodexLoginMatches(
        { email: 'alex@example.test', workspaceAccountId: null, providerAccountId: null },
        { email: 'alex@example.test', workspaceAccountId: 'ws-a', providerAccountId: 'prov-a' }
      )
    ).toThrow(PendingAccountSignInError)
    expect(() =>
      resolveCodexHomeAfterManagedAuthReadiness({
        selectedCodexHomePath: h.pendingA.managedHomePath,
        requiredCodexHomePath: h.pendingA.managedHomePath,
        getSettings: h.getSettings,
        target: { runtime: 'host' },
        resolveCurrent: () => null,
        resolveAfterUnavailable: () => null
      })
    ).toThrow(CODEX_ACCOUNT_NEEDS_SIGN_IN_MESSAGE)
    expect(
      resolveInactiveCodexAccounts(h.getSettings(), () => ({ kind: 'skip' })).map((e) => e.id)
    ).toEqual([h.real.id])
    const live = providerLiveUsageAccounts(() => ({
      ...h.getSettings(),
      claudeManagedAccounts: []
    }))
    expect(live('codex', h.pendingA.managedHomePath)).toBeUndefined()
    expect(live('codex', h.real.managedHomePath)?.account.accountId).toBe(h.real.id)
  })

  it('validates staging auth before atomic write, clears crashed auth on retry, and fills same ID in place', async () => {
    const h = await setupCodex()
    writeFileSync(
      join(h.pendingA.managedHomePath, 'auth.json'),
      makeCodexAuth('stale@example.test', 'ws-stale', 'prov-stale')
    )
    const reauthA = (authJson?: string, opts?: { activateIfSelectionWasEmpty?: boolean }) =>
      h.registration.reauthenticate(h.pendingA.id, opts, async (staging) => {
        if (authJson !== undefined) {
          writeFileSync(join(staging, 'auth.json'), authJson)
        }
      })
    await expect(reauthA(makeCodexAuth('wrong@example.test', 'ws-a', 'prov-a'))).rejects.toSatisfy(
      isSignInErr('identityMismatch', 'wrong@example.test')
    )
    expect(existsSync(join(h.pendingA.managedHomePath, 'auth.json'))).toBe(false)
    expect(existsSync(join(h.pendingA.managedHomePath, '.orca-reauth-login'))).toBe(false)
    await expect(reauthA(makeCodexAuth('alex@example.test', 'ws-b', 'prov-b'))).rejects.toSatisfy(
      isSignInErr('identityMismatch', 'workspace')
    )
    await expect(reauthA()).rejects.toSatisfy(isSignInErr('unverified'))
    await expect(
      reauthA(JSON.stringify({ auth_mode: 'apikey', OPENAI_API_KEY: 'sk-fake' }))
    ).rejects.toSatisfy(isSignInErr('unverified'))

    const resA = await reauthA(makeCodexAuth('alex@example.test', 'ws-a', 'prov-a', 'WS A'), {
      activateIfSelectionWasEmpty: true
    })
    const filledA = h.selection.requireAccount(h.pendingA.id)
    expect(isPendingManagedAccount(filledA)).toBe(false)
    expect(filledA.createdAt).toBe(200)
    expect(filledA.signedOutAt).toBeUndefined()
    expect(resA.activeAccountId).toBeNull()
    expect(resA.accounts.find((a) => a.id === h.pendingA.id)?.needsSignIn).toBeUndefined()
    expect(resA.accounts.find((a) => a.id === h.pendingB.id)?.needsSignIn).toBe(true)
    expect(h.syncAllSpy).not.toHaveBeenCalled()
    expect(h.refreshQuotaSpy).not.toHaveBeenCalled()
    expect(h.clearLastWrittenSpy).toHaveBeenCalledWith(h.pendingA.id)
    expect(h.evictCacheSpy).toHaveBeenCalledWith(h.pendingA.id)
    expect(readFileSync(join(h.pendingA.managedHomePath, 'auth.json'), 'utf-8')).toContain(
      'fake-access'
    )

    await h.registration.reauthenticate(h.pendingB.id, undefined, async (staging) =>
      writeFileSync(
        join(staging, 'auth.json'),
        makeCodexAuth('alex@example.test', 'ws-b', 'prov-b', 'WS B')
      )
    )
    expect(isPendingManagedAccount(h.selection.requireAccount(h.pendingB.id))).toBe(false)

    await h.registration.reauthenticate(h.real.id, undefined, async (staging) =>
      writeFileSync(
        join(staging, 'auth.json'),
        makeCodexAuth('updated@example.test', 'ws-u', 'prov-u')
      )
    )
    expect(h.selection.requireAccount(h.real.id).email).toBe('updated@example.test')
    expect(h.syncAllSpy).toHaveBeenCalled()
  })
})
