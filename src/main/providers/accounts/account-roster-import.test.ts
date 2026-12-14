import { describe, expect, it, vi } from 'vitest'
import type {
  ClaudeManagedAccount,
  CodexManagedAccount
} from '../../../shared/agent-accounts/managed-account-types'
import {
  openMobileE2EEV2Frame,
  sealMobileE2EEV2Frame
} from '../../../shared/remote-runtime/e2ee/mobile-e2ee-v2-framing'
import {
  ACCOUNT_ROSTER_IMPORT_CAPABILITY,
  ACCOUNT_ROSTER_IMPORT_METHOD,
  ACCOUNT_ROSTER_MAX_ROWS,
  AccountRosterImportV1ParamsSchema,
  type AccountRosterImportV1Params
} from '../../../shared/rpc-contract/accounts/account-roster-import-params'
import { createGlobalSettingsFixture } from '../../../shared/settings/global-settings-test-fixture'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import {
  AccountRosterImportRefusalError,
  sendAccountRosterImportRequest,
  type AccountRosterImportTargetGuard
} from '../../ipc/runtime-environments/requests/account-roster-import-request'
import { createAccountRosterImportMethod } from '../../runtime/rpc/methods/accounts/account-roster-import-method'
import { mergeAccountRosterImportV1 } from './account-roster-merge'
import { projectAccountRosterImportV1 } from './account-roster-projection'

const claudeRow = (
  id: string,
  email: string,
  organizationUuid: string,
  extra?: Partial<ClaudeManagedAccount>
): ClaudeManagedAccount => ({
  id,
  email,
  organizationUuid,
  organizationName: 'Acme Org',
  managedAuthPath: `/fake/claude/${id}`,
  managedAuthRuntime: 'host',
  wslDistro: null,
  wslLinuxAuthPath: null,
  authMethod: 'subscription-oauth',
  createdAt: 1000,
  updatedAt: 1000,
  lastAuthenticatedAt: 1000,
  ...extra
})

const codexRow = (
  id: string,
  email: string,
  workspaceAccountId: string | null,
  providerAccountId: string | null,
  extra?: Partial<CodexManagedAccount>
): CodexManagedAccount => ({
  id,
  email,
  managedHomePath: `/fake/codex/${id}`,
  managedHomeRuntime: 'host',
  wslDistro: null,
  wslLinuxHomePath: null,
  workspaceAccountId,
  providerAccountId,
  workspaceLabel: 'Team WS',
  createdAt: 1000,
  updatedAt: 1000,
  lastAuthenticatedAt: 1000,
  ...extra
})

function buildSourceSettings(): GlobalSettings {
  return createGlobalSettingsFixture({
    claudeManagedAccounts: [
      claudeRow('c-1', 'one@example.test', 'org-1111'),
      claudeRow('c-dup', 'ONE@example.test', 'ORG-1111'),
      claudeRow('c-2', 'two@example.test', 'org-2222'),
      claudeRow('c-3', 'three@example.test', 'org-3333'),
      claudeRow('c-4', 'four@example.test', 'org-4444'),
      claudeRow('c-wsl', 'wsl-c@example.test', 'org-wsl', {
        managedAuthRuntime: 'wsl',
        wslDistro: 'Ubuntu'
      })
    ],
    codexManagedAccounts: [
      codexRow('x-1', 'alpha@example.test', 'ws-1', 'prov-1'),
      codexRow('x-2', 'beta@example.test', 'ws-2', null),
      codexRow('x-3', 'gamma@example.test', null, 'prov-3'),
      codexRow('x-wsl', 'wsl-x@example.test', 'ws-wsl', 'prov-wsl', {
        managedHomeRuntime: 'wsl',
        wslDistro: 'Ubuntu'
      })
    ],
    providerAccountOrder: {
      claude: ['c-2', 'c-1', 'c-dup', 'c-3', 'c-4'],
      codex: ['x-3', 'x-1', 'x-2']
    },
    activeClaudeManagedAccountId: 'c-1',
    activeClaudeManagedAccountIdsByRuntime: { host: 'c-1', wsl: {} },
    activeCodexManagedAccountId: 'x-1',
    activeCodexManagedAccountIdsByRuntime: { host: 'x-1', wsl: {} },
    managedAccountDisplayNames: {
      claude: { 'c-2': 'Work Claude', 'c-1': 'Personal Claude' },
      codex: { 'x-1': 'Primary Codex' }
    },
    pausedAccounts: { claude: ['c-3'], codex: ['x-2'] },
    automaticAccountSwitching: true
  })
}

function createTargetHarness(initial?: Partial<GlobalSettings>) {
  let state = createGlobalSettingsFixture(initial)
  let seq = 0
  let writes = 0
  let claudeRev = 3
  let codexRev = 5
  const store = {
    getSettings: () => state,
    updateSettings: (patch: Partial<GlobalSettings>) => {
      writes += 1
      state = { ...state, ...patch }
      return state
    }
  }
  const method = createAccountRosterImportMethod(
    () => ({
      store,
      platform: 'linux',
      now: () => 5000,
      newAccountId: () => `target-${++seq}`,
      claude: {
        runInQueue: async (op) => op(),
        accountHome: (id) => `/isolated/claude/${id}`,
        getSelectionRevision: () => claudeRev
      },
      codex: {
        runInQueue: async (op) => op(),
        createManagedHome: async (id) => ({ managedHomePath: `/isolated/codex/${id}` }),
        getSelectionRevision: () => codexRev
      }
    }),
    { isSealedRequest: (caller) => (caller as { sealed?: boolean })?.sealed === true }
  )
  return {
    method,
    getState: () => state,
    getWrites: () => writes,
    bumpRevs: () => {
      claudeRev += 1
      codexRev += 1
    }
  }
}

const validTarget = (
  overrides?: Partial<AccountRosterImportTargetGuard>
): AccountRosterImportTargetGuard => ({
  environment: {
    id: 'env-1',
    runtimeId: 'rt-target',
    pairingRevision: 4,
    source: 'manual',
    endpoints: [
      {
        id: 'ep-1',
        kind: 'websocket',
        label: 'Primary',
        endpoint: 'wss://target.example.test',
        publicKeyB64: 'pub-key-b64',
        deviceToken: 'dev-tok'
      }
    ]
  },
  expected: { pairingRevision: 4, runtimeId: 'rt-target' },
  localRuntimeId: 'rt-source',
  advertisedCapabilities: [ACCOUNT_ROSTER_IMPORT_CAPABILITY],
  ...overrides
})

async function sendSealedOverE2EE(
  target: AccountRosterImportTargetGuard,
  payload: AccountRosterImportV1Params,
  handler: ReturnType<typeof createAccountRosterImportMethod>['handler'],
  counter: bigint
) {
  const key = new Uint8Array(32).fill(7)
  const sessionId = new Uint8Array(32).fill(9)
  let capturedFrame: Uint8Array | null = null
  const result = await sendAccountRosterImportRequest({
    target,
    buildPayload: () => payload,
    sendSealed: async (_method, params) => {
      capturedFrame = sealMobileE2EEV2Frame({
        payload: new TextEncoder().encode(JSON.stringify(params)),
        key,
        sessionId,
        direction: 'desktop-to-mobile',
        payloadKind: 'text',
        counter
      })
      const opened = openMobileE2EEV2Frame({
        frame: capturedFrame,
        key,
        sessionId,
        direction: 'desktop-to-mobile',
        payloadKind: 'text',
        expectedCounter: counter
      })
      expect(opened).not.toBeNull()
      const decoded = AccountRosterImportV1ParamsSchema.parse(
        JSON.parse(new TextDecoder().decode(opened!))
      )
      return handler(decoded, {
        caller: { sealed: true },
        clientKind: 'desktop'
      } as never)
    }
  })
  return { result, capturedFrame: capturedFrame! }
}

describe('account roster import v1', () => {
  it('projects 7 host rows without WSL/paths/secrets, seals over E2EE, and copies twice idempotently onto an empty host', async () => {
    const source = buildSourceSettings()
    const projected = projectAccountRosterImportV1(source, {
      claude: true,
      codex: true,
      automaticAccountSwitching: true
    })
    expect(projected.claude?.accounts.map((a) => a.email)).toEqual([
      'two@example.test',
      'one@example.test',
      'three@example.test',
      'four@example.test'
    ])
    expect(projected.claude?.selectedIndex).toBe(1)
    expect(projected.codex?.accounts.map((a) => a.email)).toEqual([
      'gamma@example.test',
      'alpha@example.test',
      'beta@example.test'
    ])
    expect(projected.codex?.selectedIndex).toBe(1)
    expect(JSON.stringify(projected)).not.toMatch(/\/fake\/|wsl-|token|secret/i)

    const harness = createTargetHarness({ automaticAccountSwitching: false })
    const first = await sendSealedOverE2EE(validTarget(), projected, harness.method.handler, 1n)
    const wireText = Buffer.from(first.capturedFrame).toString('utf8')
    expect(wireText).not.toContain('one@example.test')
    expect(wireText).not.toContain('Work Claude')
    expect(wireText).not.toContain('gamma@example.test')

    expect(first.result.automaticAccountSwitchingApplied).toBe(true)
    expect(first.result.claude?.outcomes.map((o) => o.status)).toEqual([
      'added',
      'added',
      'added',
      'added'
    ])
    expect(first.result.codex?.outcomes.map((o) => o.status)).toEqual(['added', 'added', 'added'])
    expect(first.result.claude?.selectedTargetAccountId).toBe(
      first.result.claude?.outcomes[1].targetAccountId
    )
    expect(first.result.claude?.selectionRevision).toBe(3)
    expect(first.result.codex?.selectedTargetAccountId).toBe(
      first.result.codex?.outcomes[1].targetAccountId
    )
    expect(first.result.codex?.selectionRevision).toBe(5)

    const afterFirst = harness.getState()
    expect(afterFirst.automaticAccountSwitching).toBe(true)
    expect(afterFirst.activeClaudeManagedAccountId).toBeNull()
    expect(afterFirst.activeCodexManagedAccountId).toBeNull()
    expect(
      afterFirst.claudeManagedAccounts.every(
        (a) => a.lastAuthenticatedAt === 0 && a.signedOutAt === 5000
      )
    ).toBe(true)
    expect(
      afterFirst.codexManagedAccounts.every(
        (a) => a.lastAuthenticatedAt === 0 && a.signedOutAt === 5000
      )
    ).toBe(true)
    expect(
      afterFirst.managedAccountDisplayNames?.claude?.[afterFirst.claudeManagedAccounts[0].id]
    ).toBe('Work Claude')
    expect(afterFirst.pausedAccounts?.claude).toEqual([afterFirst.claudeManagedAccounts[2].id])
    expect(afterFirst.pausedAccounts?.codex).toEqual([afterFirst.codexManagedAccounts[2].id])

    const writesAfterFirst = harness.getWrites()
    // Mutate source label & pause and copy again: target keeps existing IDs, order, labels, pause with zero writes.
    const mutated: AccountRosterImportV1Params = {
      ...projected,
      claude: {
        ...projected.claude!,
        accounts: projected.claude!.accounts.map((r, i) =>
          i === 0 ? { ...r, displayName: 'Renamed', paused: true } : r
        )
      }
    }
    const second = await sendSealedOverE2EE(validTarget(), mutated, harness.method.handler, 2n)
    expect(second.result.automaticAccountSwitchingApplied).toBe(false)
    expect(second.result.claude?.outcomes.every((o) => o.status === 'kept' && o.needsSignIn)).toBe(
      true
    )
    expect(second.result.codex?.outcomes.every((o) => o.status === 'kept' && o.needsSignIn)).toBe(
      true
    )
    expect(harness.getWrites()).toBe(writesAfterFirst)
    expect(harness.getState()).toEqual(afterFirst)
  })

  it('preserves existing host/WSL rows, names, pause, selection, and switching on a populated host', async () => {
    const projected = projectAccountRosterImportV1(buildSourceSettings(), {
      claude: true,
      codex: true,
      automaticAccountSwitching: true
    })
    const harness = createTargetHarness({
      claudeManagedAccounts: [
        claudeRow('exist-c1', 'one@example.test', 'org-1111'),
        claudeRow('exist-cwsl', 'wsl-target@example.test', 'org-wsl-t', {
          managedAuthRuntime: 'wsl',
          wslDistro: 'Ubuntu'
        })
      ],
      codexManagedAccounts: [
        codexRow('exist-x1', 'alpha@example.test', 'ws-1', 'prov-1'),
        codexRow('exist-xwsl', 'wsl-tx@example.test', 'ws-t', 'prov-t', {
          managedHomeRuntime: 'wsl',
          wslDistro: 'Ubuntu'
        })
      ],
      activeClaudeManagedAccountId: 'exist-c1',
      activeClaudeManagedAccountIdsByRuntime: { host: 'exist-c1', wsl: {} },
      activeCodexManagedAccountId: 'exist-x1',
      activeCodexManagedAccountIdsByRuntime: { host: 'exist-x1', wsl: {} },
      managedAccountDisplayNames: { claude: { 'exist-c1': 'Keep Local Name' } },
      pausedAccounts: { claude: ['exist-c1'] },
      automaticAccountSwitching: false
    })
    const { result } = await sendSealedOverE2EE(
      validTarget(),
      projected,
      harness.method.handler,
      1n
    )
    expect(result.automaticAccountSwitchingApplied).toBe(false)
    expect(result.claude?.selectedTargetAccountId).toBeNull()
    expect(result.codex?.selectedTargetAccountId).toBeNull()
    expect(result.claude?.outcomes[1]).toMatchObject({
      targetAccountId: 'exist-c1',
      status: 'kept',
      needsSignIn: false
    })
    expect(result.codex?.outcomes[1]).toMatchObject({
      targetAccountId: 'exist-x1',
      status: 'kept',
      needsSignIn: false
    })
    const final = harness.getState()
    expect(final.automaticAccountSwitching).toBe(false)
    expect(final.managedAccountDisplayNames?.claude?.['exist-c1']).toBe('Keep Local Name')
    expect(final.claudeManagedAccounts.some((a) => a.id === 'exist-cwsl')).toBe(true)
    expect(final.codexManagedAccounts.some((a) => a.id === 'exist-xwsl')).toBe(true)
    expect(final.claudeManagedAccounts).toHaveLength(5)
    expect(final.codexManagedAccounts).toHaveLength(4)
  })

  it('recovers idempotently after a lost reply, restart, and repeat', async () => {
    const projected = projectAccountRosterImportV1(buildSourceSettings(), {
      claude: true,
      codex: true,
      automaticAccountSwitching: true
    })
    const firstBoot = createTargetHarness({ automaticAccountSwitching: false })
    // Simulate lost reply: discard return value after target commits.
    await sendSealedOverE2EE(validTarget(), projected, firstBoot.method.handler, 1n)
    const persistedSnapshot: GlobalSettings = JSON.parse(JSON.stringify(firstBoot.getState()))

    // Simulate restart on same persisted store and repeat the exact request.
    const secondBoot = createTargetHarness(persistedSnapshot)
    const repeated = await sendSealedOverE2EE(
      validTarget(),
      projected,
      secondBoot.method.handler,
      2n
    )
    expect(repeated.result.claude?.outcomes.every((o) => o.status === 'kept')).toBe(true)
    expect(repeated.result.codex?.outcomes.every((o) => o.status === 'kept')).toBe(true)
    expect(secondBoot.getWrites()).toBe(0)
    expect(secondBoot.getState()).toEqual(persistedSnapshot)
  })

  it('commits providers independently, handles duplicates/conflicts, and skips Windows targets', async () => {
    let state = createGlobalSettingsFixture({
      codexManagedAccounts: [codexRow('cx-1', 'conflict@example.test', 'ws-a', 'prov-a')]
    })
    const store = {
      getSettings: () => state,
      updateSettings: (patch: Partial<GlobalSettings>) => {
        state = { ...state, ...patch }
        return state
      }
    }
    const partial = await mergeAccountRosterImportV1(
      {
        version: 1,
        claude: {
          accounts: [
            { email: 'a@example.test', organizationUuid: 'org-a', paused: false },
            { email: 'A@example.test', organizationUuid: 'ORG-A', paused: false }
          ]
        },
        codex: {
          accounts: [
            {
              email: 'conflict@example.test',
              workspaceAccountId: 'ws-a',
              providerAccountId: 'prov-other',
              paused: false
            }
          ]
        }
      },
      {
        store,
        platform: 'linux',
        newAccountId: () => 'new-1',
        now: () => 2000,
        claude: {
          runInQueue: async (op) => op(),
          accountHome: (id) => `/c/${id}`,
          getSelectionRevision: () => 1
        },
        codex: {
          runInQueue: async (op) => op(),
          createManagedHome: async () => {
            throw new Error('disk full')
          },
          getSelectionRevision: () => 2
        }
      }
    )
    expect(partial.claude?.outcomes.map((o) => [o.status, o.reason])).toEqual([
      ['added', undefined],
      ['skipped', 'duplicateInSource']
    ])
    expect(partial.codex?.outcomes[0]).toMatchObject({
      status: 'skipped',
      reason: 'identityConflict'
    })
    expect(state.claudeManagedAccounts).toHaveLength(1)

    const failedCodex = await mergeAccountRosterImportV1(
      {
        version: 1,
        codex: {
          accounts: [{ email: 'fresh@example.test', workspaceAccountId: 'ws-new', paused: false }]
        }
      },
      {
        store,
        platform: 'linux',
        codex: {
          runInQueue: async (op) => op(),
          createManagedHome: async () => {
            throw new Error('secret-token-should-not-leak')
          },
          getSelectionRevision: () => 2
        }
      }
    )
    expect(failedCodex.codex?.outcomes[0]).toMatchObject({
      status: 'failed',
      reason: 'providerFailed'
    })
    expect(JSON.stringify(failedCodex)).not.toContain('secret-token')

    const winResult = await mergeAccountRosterImportV1(
      {
        version: 1,
        claude: {
          accounts: [{ email: 'w@example.test', organizationUuid: 'org-w', paused: false }]
        }
      },
      {
        store,
        platform: 'win32',
        claude: {
          runInQueue: async (op) => op(),
          accountHome: (id) => `/c/${id}`,
          getSelectionRevision: () => 1
        }
      }
    )
    expect(winResult.claude?.outcomes[0]).toMatchObject({
      status: 'skipped',
      reason: 'windowsUnsupported'
    })
  })

  it('refuses self, shared, WSL, wrong pairing, unsealed, unsupported, malicious payloads, and mobile callers without leaking fields', async () => {
    const buildPayload = vi.fn((): AccountRosterImportV1Params => ({
      version: 1,
      claude: {
        accounts: [
          {
            email: 'private-secret@example.test',
            organizationUuid: 'org-secret',
            displayName: 'TopSecretLabel',
            paused: false
          }
        ]
      }
    }))
    const sendSealed = vi.fn(async () => ({ automaticAccountSwitchingApplied: false }))
    const targetRefusals: [string, AccountRosterImportTargetGuard][] = [
      ['selfTarget', validTarget({ localRuntimeId: 'rt-target' })],
      ['sharedHost', validTarget({ isSharedHost: true })],
      ['sharedHost', validTarget({ environment: { ...validTarget().environment, shared: true } })],
      [
        'wslHost',
        validTarget({
          environment: {
            ...validTarget().environment,
            orcadDeployment: { kind: 'wsl', distro: 'Ubuntu', localPort: 1000, remotePort: 1000 }
          }
        })
      ],
      [
        'pairingChanged',
        validTarget({ expected: { pairingRevision: 99, runtimeId: 'rt-target' } })
      ],
      ['pairingChanged', validTarget({ expected: { pairingRevision: 4, runtimeId: 'rt-other' } })],
      [
        'unsealedTarget',
        validTarget({
          environment: {
            ...validTarget().environment,
            endpoints: [
              {
                id: 'ep-unsealed',
                kind: 'websocket',
                label: 'No Key',
                endpoint: 'wss://box.example.test',
                publicKeyB64: '',
                deviceToken: ''
              }
            ]
          }
        })
      ],
      ['unsupportedTarget', validTarget({ advertisedCapabilities: [] })]
    ]
    for (const [expectedCode, target] of targetRefusals) {
      let caught: unknown
      try {
        await sendAccountRosterImportRequest({ target, buildPayload, sendSealed })
      } catch (error) {
        caught = error
      }
      expect(caught).toBeInstanceOf(AccountRosterImportRefusalError)
      expect((caught as AccountRosterImportRefusalError).code).toBe(expectedCode)
      expect((caught as Error).message).not.toMatch(/private-secret|TopSecretLabel/)
    }
    expect(buildPayload).not.toHaveBeenCalled()
    expect(sendSealed).not.toHaveBeenCalled()

    const maliciousPayloads: unknown[] = [
      { version: 1, extraField: 'nope' },
      {
        version: 1,
        claude: {
          accounts: [{ email: 'a@example.test', organizationUuid: 'org-1', paused: false }],
          selectedIndex: 5
        }
      },
      {
        version: 1,
        claude: {
          accounts: [
            {
              email: 'a@example.test',
              organizationUuid: 'org-1',
              displayName: 'bad\u0007bell',
              paused: false
            }
          ]
        }
      },
      {
        version: 1,
        claude: {
          accounts: Array.from({ length: ACCOUNT_ROSTER_MAX_ROWS + 1 }, (_, i) => ({
            email: `u${i}@example.test`,
            organizationUuid: `org-${i}`,
            paused: false
          }))
        }
      }
    ]
    for (const bad of maliciousPayloads) {
      await expect(
        sendAccountRosterImportRequest({
          target: validTarget(),
          buildPayload: () => bad as AccountRosterImportV1Params,
          sendSealed
        })
      ).rejects.toMatchObject({ code: 'invalidPayload' })
    }
    expect(sendSealed).not.toHaveBeenCalled()

    const harness = createTargetHarness()
    expect(harness.method.name).toBe(ACCOUNT_ROSTER_IMPORT_METHOD)
    expect(harness.method.share).toBe('not-shared')
    expect(harness.method.permission).toBe('accounts-admin')
    await expect(
      harness.method.handler({ version: 1 }, {
        caller: { sealed: true },
        clientKind: 'mobile'
      } as never)
    ).rejects.toThrow(/owning paired Orca desktop/)
    await expect(
      harness.method.handler({ version: 1 }, {
        caller: { sealed: false },
        clientKind: 'desktop'
      } as never)
    ).rejects.toThrow(/encrypted paired connection/)
  })
})
