import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import type { Store } from '../../../persistence/loading-store/store'
import { createSettings } from '../runtime-home-settings-test-fixtures'
import {
  createCodexAccountRecord,
  createCodexAuthJson,
  createManagedAuth,
  createStore,
  getRuntimeCodexAuthPath,
  getRuntimeCodexHomePath,
  getSharedRuntimeAuthProvenancePath,
  getSystemCodexAuthPath,
  setRealHomeRoutableForTest,
  setupRuntimeHomeTest,
  teardownRuntimeHomeTest,
  testState
} from '../runtime-home-service-test-harness'

vi.mock('electron', () => ({
  app: {
    getPath: () => testState.userDataDir
  }
}))
beforeEach(() => installFakeAppEnvironment({ getPath: () => testState.userDataDir }))

vi.mock(import('node:os'), async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    homedir: () => testState.fakeHomeDir
  }
})

// CodexRuntimeHomeService takes the Store class; the harness double implements only what it reads.
function asStore(store: ReturnType<typeof createStore>): Store {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runtime-home service reads only getSettings and updateSettings, which the double implements; Store is a class, so a structural double cannot satisfy it without the cast.
  return store as unknown as Store
}

describe('CodexRuntimeHomeService', () => {
  beforeEach(() => {
    setupRuntimeHomeTest()
  })

  afterEach(() => {
    teardownRuntimeHomeTest()
  })

  it('refuses to read runtime auth back into a duplicate account while a home is unreadable', async () => {
    if (process.platform === 'win32' || process.getuid?.() === 0) {
      return
    }
    const runtimeAuthPath = getRuntimeCodexAuthPath()
    writeFileSync(
      getSystemCodexAuthPath(),
      createCodexAuthJson('system@example.com', 'acct-system', 'system'),
      'utf-8'
    )
    const authX = createCodexAuthJson('x@example.com', 'acct-x', 'x', 1)
    const authXRefreshed = createCodexAuthJson('x@example.com', 'acct-x', 'x-refreshed', 2)
    const homeX1 = createManagedAuth(testState.userDataDir, 'account-x1', authX)
    const homeX2 = createManagedAuth(testState.userDataDir, 'account-x2', authX)
    const homeB = createManagedAuth(
      testState.userDataDir,
      'account-b',
      createCodexAuthJson('b@example.com', 'acct-b', 'b')
    )
    mkdirSync(getRuntimeCodexHomePath(), { recursive: true })
    writeFileSync(runtimeAuthPath, authXRefreshed, 'utf-8')
    writeFileSync(
      getSharedRuntimeAuthProvenancePath(),
      `${JSON.stringify({ owner: 'managed', accountId: 'account-x1' })}\n`,
      'utf-8'
    )
    chmodSync(join(homeX1, 'auth.json'), 0o000)
    rmSync(join(homeB, 'auth.json'), { force: true })
    const store = createStore(
      createSettings({
        codexManagedAccounts: [
          createCodexAccountRecord('account-x1', 'x@example.com', 'acct-x', homeX1),
          createCodexAccountRecord('account-x2', 'x@example.com', 'acct-x', homeX2),
          createCodexAccountRecord('account-b', 'b@example.com', 'acct-b', homeB)
        ],
        activeCodexManagedAccountId: 'account-b',
        activeCodexManagedAccountIdsByRuntime: { host: 'account-b', wsl: {} }
      })
    )
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { CodexRuntimeHomeService } = await import('../../runtime-home-service')
    new CodexRuntimeHomeService(asStore(store))

    expect(readFileSync(join(homeX2, 'auth.json'), 'utf-8')).toBe(authX)
  })

  it('repairs a corrupt system-default snapshot from the live ~/.codex auth on deselect', async () => {
    const runtimeAuthPath = getRuntimeCodexAuthPath()
    writeFileSync(getSystemCodexAuthPath(), '{"account":"system"}\n', 'utf-8')
    const managedAuth = createCodexAuthJson('user@example.com', 'acct-1', 'managed')
    const managedHomePath = createManagedAuth(testState.userDataDir, 'account-1', managedAuth)
    const settings = createSettings({
      codexManagedAccounts: [
        {
          id: 'account-1',
          email: 'user@example.com',
          managedHomePath,
          providerAccountId: 'acct-1',
          workspaceLabel: null,
          workspaceAccountId: 'acct-1',
          createdAt: 1,
          updatedAt: 1,
          lastAuthenticatedAt: 1
        }
      ],
      activeCodexManagedAccountId: null
    })
    const store = createStore(settings)

    const { CodexRuntimeHomeService } = await import('../../runtime-home-service')
    const service = new CodexRuntimeHomeService(asStore(store))
    settings.activeCodexManagedAccountId = 'account-1'
    service.syncForCurrentSelection()

    const snapshotPath = join(
      testState.userDataDir,
      'codex-runtime-home',
      'system-default-auth.json'
    )
    writeFileSync(snapshotPath, '{not valid json', 'utf-8')
    settings.activeCodexManagedAccountId = null
    service.syncForCurrentSelection()

    expect(readFileSync(runtimeAuthPath, 'utf-8')).toBe('{"account":"system"}\n')
    expect(existsSync(snapshotPath)).toBe(true)
    expect(JSON.parse(readFileSync(snapshotPath, 'utf-8'))).toEqual({
      authJson: '{"account":"system"}\n'
    })
  })

  it('restores system default when stale Codex credentials are rejected on deselect', async () => {
    const runtimeAuthPath = getRuntimeCodexAuthPath()
    writeFileSync(getSystemCodexAuthPath(), '{"account":"system-old"}\n', 'utf-8')
    const selectedAuth = createCodexAuthJson('selected@example.com', 'acct-selected', 'selected')
    const staleLivePtyAuth = createCodexAuthJson('stale@example.com', 'acct-stale', 'stale')
    const managedHomePath = createManagedAuth(testState.userDataDir, 'account-1', selectedAuth)
    const managedAuthPath = join(managedHomePath, 'auth.json')
    const settings = createSettings({
      codexManagedAccounts: [
        {
          id: 'account-1',
          email: 'selected@example.com',
          managedHomePath,
          providerAccountId: 'acct-selected',
          workspaceLabel: null,
          workspaceAccountId: 'acct-selected',
          createdAt: 1,
          updatedAt: 1,
          lastAuthenticatedAt: 1
        }
      ]
    })
    const store = createStore(settings)

    const { CodexRuntimeHomeService } = await import('../../runtime-home-service')
    const service = new CodexRuntimeHomeService(asStore(store))

    settings.activeCodexManagedAccountId = 'account-1'
    service.syncForCurrentSelection()

    writeFileSync(runtimeAuthPath, staleLivePtyAuth, 'utf-8')
    settings.activeCodexManagedAccountId = null
    service.syncForCurrentSelection()

    expect(readFileSync(managedAuthPath, 'utf-8')).toBe(selectedAuth)
    expect(readFileSync(runtimeAuthPath, 'utf-8')).toBe('{"account":"system-old"}\n')
  })

  it('writes the provenance record once when signed-out syncs repeat', async () => {
    setRealHomeRoutableForTest(false)
    const store = createStore(createSettings())
    const { CodexRuntimeHomeService } = await import('../../runtime-home-service')
    const service = new CodexRuntimeHomeService(asStore(store))

    const provenancePath = getSharedRuntimeAuthProvenancePath()
    const initialIno = statSync(provenancePath, { bigint: true }).ino
    expect(JSON.parse(readFileSync(provenancePath, 'utf-8'))).toEqual({
      owner: 'system-default',
      authJson: null
    })

    service.syncForCurrentSelection()
    service.syncForCurrentSelection()

    expect(statSync(provenancePath, { bigint: true }).ino).toBe(initialIno)
    expect(JSON.parse(readFileSync(provenancePath, 'utf-8'))).toEqual({
      owner: 'system-default',
      authJson: null
    })
  })

  it('keeps a login change cut off after the pending record fenced from the wrong account', async () => {
    const authA = createCodexAuthJson('a@example.com', 'acct-a', 'refresh-a')
    const authB = createCodexAuthJson('b@example.com', 'acct-b', 'refresh-b')
    const { SharedCodexHomeLayout } = await import('../shared-codex-home-layout')
    const { SharedRuntimeAuthProvenance } = await import('./shared-runtime-auth-provenance')
    const { SharedRuntimeAuthFile } = await import('./shared-runtime-auth-file')
    const layout = new SharedCodexHomeLayout()
    const provenance = new SharedRuntimeAuthProvenance(layout)
    const runtimeAuth = new SharedRuntimeAuthFile(layout, provenance)

    expect(runtimeAuth.write(authA, { owner: 'system-default' })).toBe(true)
    provenance.persist({
      owner: 'pending',
      next: { owner: 'managed', accountId: 'account-b' },
      runtimeAuthJson: authB
    })

    expect(JSON.parse(readFileSync(getSharedRuntimeAuthProvenancePath(), 'utf-8'))).toEqual({
      owner: 'pending',
      next: { owner: 'managed', accountId: 'account-b' },
      runtimeAuthJson: authB
    })
    expect(provenance.resolveStatus()).toEqual({ kind: 'fenced' })

    writeFileSync(getRuntimeCodexAuthPath(), authB, 'utf-8')
    expect(provenance.resolveStatus()).toEqual({
      kind: 'committed',
      provenance: { owner: 'managed', accountId: 'account-b' }
    })
    expect(JSON.parse(readFileSync(getSharedRuntimeAuthProvenancePath(), 'utf-8'))).toEqual({
      owner: 'managed',
      accountId: 'account-b'
    })
  })

  it('exposes workspaceAccountId on the host system-default identity when present in ~/.codex/auth.json', async () => {
    const payload = Buffer.from(
      JSON.stringify({
        email: 'work@example.test',
        'https://api.openai.com/auth': {
          chatgpt_account_id: 'acct-work',
          workspace_account_id: 'ws-team-1',
          workspace_name: 'Acme'
        }
      })
    ).toString('base64url')
    writeFileSync(
      getSystemCodexAuthPath(),
      JSON.stringify({
        auth_mode: 'chatgpt',
        tokens: {
          account_id: 'acct-work',
          id_token: `header.${payload}.sig`,
          access_token: 'access',
          refresh_token: 'refresh'
        }
      }),
      'utf-8'
    )
    const { CodexAccountIdentity } = await import('../../credentials/codex-account-identity')
    const identity = new CodexAccountIdentity((candidatePath) => candidatePath)
    const resolved = identity.resolveSystemDefault({
      skipsOpenAiAuth: false,
      keepsLoginInFile: true
    })

    expect(resolved).toEqual({
      hasAuth: true,
      authKind: 'oauth',
      email: 'work@example.test',
      providerAccountId: 'acct-work',
      workspaceLabel: 'Acme',
      workspaceAccountId: 'ws-team-1'
    })
  })
})
