import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import { applyBotUpdates } from '../../../../shared/rpc-contract/bots-params'
import {
  _resetSecretStoreForTests,
  setSecretStore,
  type SecretStore
} from '../../../../shared/secure-storage/secret-store'
import { useBotProviderStorageRoot } from '../../../bots/bot-provider-store'
import { BOT_PROVIDER_METHODS } from './bots-providers'
import type { RpcContext } from '../core'

function createMockSecretStore(): SecretStore {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (plainText: string) =>
      Buffer.from(`ENC:${Buffer.from(plainText, 'utf8').toString('base64')}`, 'utf8'),
    decryptString: (cipher: Buffer) =>
      Buffer.from(cipher.toString('utf8').slice('ENC:'.length), 'base64').toString('utf8'),
    describeProtectionGap: () => null,
    describeSealing: () => ({ kind: 'os-keychain' })
  }
}

function makeBot(overrides: Partial<Bot> = {}): Bot {
  return {
    id: overrides.id ?? 'bot-rpc-1',
    name: overrides.name ?? 'RPC Bot',
    hostId: 'local',
    folder: 'rpc-bot',
    folderWorkspaceId: 'fw-rpc-1',
    agent: overrides.agent ?? 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: null,
    createdAt: 1700000000000,
    updatedAt: 1700000000000,
    ...overrides
  }
}

describe('bots.providers.* RPC methods & BotUpdate execution migration (A09, A11)', () => {
  let tempRoot: string

  beforeEach(() => {
    tempRoot = mkdtempSync(join(tmpdir(), 'orca-bot-provider-rpc-'))
    setSecretStore(createMockSecretStore())
    useBotProviderStorageRoot(tempRoot)
  })

  afterEach(() => {
    useBotProviderStorageRoot(null)
    _resetSecretStoreForTests()
    rmSync(tempRoot, { recursive: true, force: true })
  })

  it('creates, lists, rotates/clears credentials without plaintext echo, and blocks deleting referenced providers (A09, A11)', async () => {
    const bots: Bot[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies only the RpcContext fields accessed by BOT_PROVIDER_METHODS.
    const ownerContext = {
      caller: undefined,
      runtime: {
        bots: {
          list: () => bots
        }
      }
    } as unknown as RpcContext

    const [listMethod, createMethod, _updateMethod, deleteMethod, setCredMethod, delCredMethod] =
      BOT_PROVIDER_METHODS

    const secret1 = 'sk-ant-mock-rpc-secret-1111'
    const created = await createMethod.handler(
      {
        displayName: 'RPC Claude Org',
        adapter: 'claude',
        protocol: 'anthropic-messages',
        baseUrl: 'https://api.anthropic.com',
        defaultModel: 'claude-sonnet-4-5',
        apiKey: secret1
      },
      ownerContext
    )

    expect(created.provider.hasCredential).toBe(true)
    expect(JSON.stringify(created)).not.toContain(secret1)

    const listed = await listMethod.handler({}, ownerContext)
    expect(listed.providers).toHaveLength(1)
    expect(JSON.stringify(listed)).not.toContain(secret1)

    // Bind a bot to this provider via applyBotUpdates
    const boundBot = applyBotUpdates(makeBot(), {
      execution: { authMode: 'provider', providerId: created.provider.id }
    })
    bots.push(boundBot)
    expect(boundBot.execution).toEqual({ authMode: 'provider', providerId: created.provider.id })

    // Deleting a provider still bound to a bot fails with provider_in_use
    await expect(
      deleteMethod.handler({ providerId: created.provider.id }, ownerContext)
    ).rejects.toThrow(/referenced by 1 bot/i)

    // Rotating & removing credentials never echoes the key
    const secret2 = 'sk-ant-mock-rpc-secret-2222'
    const rotated = await setCredMethod.handler(
      { providerId: created.provider.id, apiKey: secret2 },
      ownerContext
    )
    expect(JSON.stringify(rotated)).not.toContain(secret2)

    const cleared = await delCredMethod.handler({ providerId: created.provider.id }, ownerContext)
    expect(cleared.provider.hasCredential).toBe(false)

    // Unbinding bot via host_default or agent change clears execution cleanly (A11)
    const unbound = applyBotUpdates(boundBot, { execution: { authMode: 'host_default' } })
    expect(unbound.execution).toBeUndefined()
    const switchedAgent = applyBotUpdates(boundBot, { agent: 'codex' })
    expect(switchedAgent.execution).toBeUndefined()

    bots.splice(0, bots.length, unbound)
    const deleted = await deleteMethod.handler({ providerId: created.provider.id }, ownerContext)
    expect(deleted.deleted).toBe(true)
  })
})
