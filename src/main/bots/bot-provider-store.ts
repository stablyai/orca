import { randomBytes, randomUUID } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import * as z from 'zod'
import type { Bot } from '../../shared/bot-types'
import { BotProviderError } from '../../shared/bots/bot-provider-errors'
import {
  ANTHROPIC_DEFAULT_BASE_URL,
  ProviderConfigSchema,
  isAdapterProtocolCompatible,
  normalizeBotExecutionConfig,
  providerEffectiveBaseUrl,
  validateProviderBaseUrl,
  type BotProviderAdapter,
  type BotProviderProtocol,
  type ProviderConfig,
  type ProviderConfigPublicView
} from '../../shared/bots/bot-provider-types'
import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { durableWriteTempPath, writeFileDurable } from '../filesystem/durable-file-write'
import {
  BotProviderCredentialStore,
  defaultBotProviderStorageRoot
} from './bot-provider-credentials'

const ProviderStoreFileSchema = lazyZodSchema(() =>
  z.object({
    version: z.literal(1),
    providers: z.array(ProviderConfigSchema)
  })
)

export function botProvidersFilePath(storageRoot: string): string {
  return join(storageRoot, 'bot-providers.json')
}

export type CreateBotProviderInput = {
  displayName: string
  adapter: BotProviderAdapter
  protocol: BotProviderProtocol
  baseUrl?: string
  defaultModel?: string
}

export type UpdateBotProviderInput = {
  displayName?: string
  baseUrl?: string | null
  defaultModel?: string | null
}

function validateOptionalBaseUrl(baseUrl: string | undefined): string | undefined {
  if (baseUrl === undefined || baseUrl.trim() === '') {
    return undefined
  }
  const checked = validateProviderBaseUrl(baseUrl)
  if (!checked.ok) {
    throw new BotProviderError('invalid_base_url', checked.reason)
  }
  return checked.normalizedUrl
}

const pendingStoreWritesByPath = new Map<string, Promise<void>>()

export class BotProviderStore {
  constructor(
    private readonly storageRoot: string = defaultBotProviderStorageRoot(),
    private readonly credentials: BotProviderCredentialStore = new BotProviderCredentialStore(
      storageRoot
    )
  ) {}

  private filePath(): string {
    return botProvidersFilePath(this.storageRoot)
  }

  async list(): Promise<ProviderConfig[]> {
    let raw: string
    try {
      raw = await readFile(this.filePath(), 'utf8')
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        return []
      }
      throw error
    }
    let json: unknown
    try {
      json = JSON.parse(raw)
    } catch (cause) {
      throw new BotProviderError(
        'missing_provider_config',
        `Provider store file "${this.filePath()}" is corrupted (invalid JSON) and was left untouched. Repair or remove it before modifying providers.`,
        { cause }
      )
    }
    const parsed = ProviderStoreFileSchema.safeParse(json)
    if (!parsed.success) {
      throw new BotProviderError(
        'missing_provider_config',
        `Provider store file "${this.filePath()}" has an invalid schema or unsupported version and was left untouched. Repair or remove it before modifying providers.`,
        { cause: parsed.error }
      )
    }
    return parsed.data.providers
  }

  async listPublic(
    executionHostId: string = LOCAL_EXECUTION_HOST_ID,
    bots?: readonly (Pick<Bot, 'id' | 'execution'> & Partial<Pick<Bot, 'name'>>)[]
  ): Promise<ProviderConfigPublicView[]> {
    const providers = await this.list()
    return Promise.all(
      providers.map((provider) => this.toPublicView(provider, executionHostId, bots))
    )
  }

  async toPublicView(
    provider: ProviderConfig,
    executionHostId: string = LOCAL_EXECUTION_HOST_ID,
    bots?: readonly (Pick<Bot, 'id' | 'execution'> & Partial<Pick<Bot, 'name'>>)[]
  ): Promise<ProviderConfigPublicView> {
    const lookup = {
      providerId: provider.id,
      credentialRef: provider.credentialRef,
      executionHostId
    }
    const credentialProtection = await this.credentials.describeProtection(lookup)
    const hasCredential =
      credentialProtection === 'os-keychain' || credentialProtection === 'host-key'
    const effectiveBaseUrl = providerEffectiveBaseUrl(provider)
    const referencedByBots = bots
      ? bots
          .filter((bot) => {
            const exec = normalizeBotExecutionConfig(bot.execution)
            return exec.authMode === 'provider' && exec.providerId === provider.id
          })
          .map((bot) => ({ id: bot.id, name: bot.name ?? bot.id }))
      : undefined
    return {
      ...provider,
      hasCredential,
      credentialProtection,
      needsReverification:
        effectiveBaseUrl !== ANTHROPIC_DEFAULT_BASE_URL &&
        provider.verifiedBaseUrl !== effectiveBaseUrl,
      ...(referencedByBots !== undefined ? { referencedByBots } : {})
    }
  }

  async get(providerId: string): Promise<ProviderConfig | null> {
    const providers = await this.list()
    return providers.find((entry) => entry.id === providerId) ?? null
  }

  private async persist(providers: readonly ProviderConfig[]): Promise<void> {
    const path = this.filePath()
    await mkdir(dirname(path), { recursive: true, mode: 0o700 })
    await writeFileDurable(
      durableWriteTempPath(path),
      path,
      `${JSON.stringify({ version: 1, providers }, null, 2)}\n`,
      0o600
    )
  }

  async create(input: CreateBotProviderInput): Promise<ProviderConfig> {
    if (!isAdapterProtocolCompatible(input.adapter, input.protocol)) {
      throw new BotProviderError(
        'incompatible_provider_adapter',
        `Protocol "${input.protocol}" is not supported by adapter "${input.adapter}".`
      )
    }
    const normalizedBaseUrl = validateOptionalBaseUrl(input.baseUrl)
    const now = Date.now()
    const created = ProviderConfigSchema.parse({
      id: `prov_${randomUUID()}`,
      displayName: input.displayName.trim(),
      adapter: input.adapter,
      protocol: input.protocol,
      ...(normalizedBaseUrl ? { baseUrl: normalizedBaseUrl } : {}),
      ...(input.defaultModel?.trim() ? { defaultModel: input.defaultModel.trim() } : {}),
      credentialRef: `cred_${randomBytes(12).toString('base64url')}`,
      configVersion: 1,
      createdAt: now,
      updatedAt: now
    })
    await runKeyedSerializedOperation(pendingStoreWritesByPath, this.filePath(), async () => {
      const providers = [...(await this.list()), created]
      await this.persist(providers)
    })
    return created
  }

  private async mutateProvider(
    providerId: string,
    transform: (existing: ProviderConfig) => ProviderConfig
  ): Promise<ProviderConfig> {
    return runKeyedSerializedOperation(pendingStoreWritesByPath, this.filePath(), async () => {
      const providers = await this.list()
      const index = providers.findIndex((entry) => entry.id === providerId)
      if (index === -1) {
        throw new BotProviderError(
          'missing_provider_config',
          `Provider "${providerId}" not found.`,
          { providerId }
        )
      }
      const updated = ProviderConfigSchema.parse(transform(providers[index]!))
      const next = [...providers]
      next[index] = updated
      await this.persist(next)
      return updated
    })
  }

  async update(providerId: string, patch: UpdateBotProviderInput): Promise<ProviderConfig> {
    return this.mutateProvider(providerId, (existing) => {
      const nextBaseUrl =
        patch.baseUrl === undefined
          ? existing.baseUrl
          : patch.baseUrl === null || patch.baseUrl.trim() === ''
            ? undefined
            : validateOptionalBaseUrl(patch.baseUrl)
      const nextDefaultModel =
        patch.defaultModel === undefined
          ? existing.defaultModel
          : patch.defaultModel === null || patch.defaultModel.trim() === ''
            ? undefined
            : patch.defaultModel.trim()
      return {
        ...existing,
        displayName:
          patch.displayName !== undefined ? patch.displayName.trim() : existing.displayName,
        ...(nextBaseUrl ? { baseUrl: nextBaseUrl } : { baseUrl: undefined }),
        ...(nextDefaultModel ? { defaultModel: nextDefaultModel } : { defaultModel: undefined }),
        // Changing the endpoint invalidates previous verification until re-tested.
        verifiedBaseUrl: nextBaseUrl !== existing.baseUrl ? undefined : existing.verifiedBaseUrl,
        configVersion: existing.configVersion + 1,
        updatedAt: Date.now()
      }
    })
  }

  async markVerified(providerId: string, verifiedBaseUrl: string): Promise<ProviderConfig> {
    return this.mutateProvider(providerId, (existing) => ({
      ...existing,
      verifiedBaseUrl,
      updatedAt: Date.now()
    }))
  }

  async bumpConfigVersion(providerId: string): Promise<ProviderConfig> {
    return this.mutateProvider(providerId, (existing) => ({
      ...existing,
      configVersion: existing.configVersion + 1,
      updatedAt: Date.now()
    }))
  }

  async delete(
    providerId: string,
    options: {
      bots?: readonly (Pick<Bot, 'id' | 'execution'> & Partial<Pick<Bot, 'name'>>)[]
      executionHostId?: string
    } = {}
  ): Promise<void> {
    const deletedTarget = await runKeyedSerializedOperation(
      pendingStoreWritesByPath,
      this.filePath(),
      async () => {
        const providers = await this.list()
        const target = providers.find((entry) => entry.id === providerId)
        if (!target) {
          return null
        }
        const referencingBots = (options.bots ?? []).filter((bot) => {
          const exec = normalizeBotExecutionConfig(bot.execution)
          return exec.authMode === 'provider' && exec.providerId === providerId
        })
        const referencingBotIds = referencingBots.map((bot) => bot.id)
        if (referencingBotIds.length > 0) {
          const referencingLabels = referencingBots.map((bot) => bot.name?.trim() || bot.id)
          throw new BotProviderError(
            'provider_in_use',
            `Cannot delete provider "${target.displayName}" while referenced by ${referencingBotIds.length} bot(s) (${referencingLabels.join(', ')}). Unbind those bots first.`,
            { providerId, referencedByBotIds: referencingBotIds }
          )
        }
        await this.persist(providers.filter((entry) => entry.id !== providerId))
        return target
      }
    )
    if (deletedTarget) {
      await this.credentials.delete({
        credentialRef: deletedTarget.credentialRef,
        executionHostId: options.executionHostId
      })
    }
  }
}

let sharedStorageRootOverride: string | null = null

export function useBotProviderStorageRoot(root: string | null): void {
  sharedStorageRootOverride = root
}

export function getBotProviderStorageRoot(): string {
  return sharedStorageRootOverride ?? defaultBotProviderStorageRoot()
}

export function createHostBotProviderServices(storageRoot: string = getBotProviderStorageRoot()): {
  credentials: BotProviderCredentialStore
  providers: BotProviderStore
} {
  const credentials = new BotProviderCredentialStore(storageRoot)
  const providers = new BotProviderStore(storageRoot, credentials)
  return { credentials, providers }
}
