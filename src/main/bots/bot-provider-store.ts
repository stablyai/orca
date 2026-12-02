import { randomBytes, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import * as z from 'zod'
import type { Bot } from '../../shared/bot-types'
import { BotProviderError } from '../../shared/bots/bot-provider-errors'
import {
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
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { writeFileAtomically } from '../filesystem/atomic-file-publication'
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

  list(): ProviderConfig[] {
    let raw: string
    try {
      raw = readFileSync(this.filePath(), 'utf8')
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        return []
      }
      throw error
    }
    try {
      const parsed = ProviderStoreFileSchema.safeParse(JSON.parse(raw))
      return parsed.success ? parsed.data.providers : []
    } catch {
      return []
    }
  }

  listPublic(executionHostId: string = LOCAL_EXECUTION_HOST_ID): ProviderConfigPublicView[] {
    return this.list().map((provider) => this.toPublicView(provider, executionHostId))
  }

  toPublicView(
    provider: ProviderConfig,
    executionHostId: string = LOCAL_EXECUTION_HOST_ID
  ): ProviderConfigPublicView {
    const lookup = {
      providerId: provider.id,
      credentialRef: provider.credentialRef,
      executionHostId
    }
    const hasCredential = this.credentials.has(lookup)
    const credentialProtection = this.credentials.describeProtection(lookup)
    const effectiveBaseUrl = providerEffectiveBaseUrl(provider)
    return {
      ...provider,
      hasCredential,
      credentialProtection,
      needsReverification: provider.verifiedBaseUrl !== effectiveBaseUrl
    }
  }

  get(providerId: string): ProviderConfig | null {
    return this.list().find((entry) => entry.id === providerId) ?? null
  }

  private persist(providers: readonly ProviderConfig[]): void {
    const path = this.filePath()
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    writeFileAtomically(path, `${JSON.stringify({ version: 1, providers }, null, 2)}\n`, {
      mode: 0o600
    })
  }

  create(input: CreateBotProviderInput): ProviderConfig {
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
    const providers = [...this.list(), created]
    this.persist(providers)
    return created
  }

  update(providerId: string, patch: UpdateBotProviderInput): ProviderConfig {
    const providers = this.list()
    const index = providers.findIndex((entry) => entry.id === providerId)
    if (index === -1) {
      throw new BotProviderError('missing_provider_config', `Provider "${providerId}" not found.`, {
        providerId
      })
    }
    const existing = providers[index]!
    const nextBaseUrl =
      patch.baseUrl === undefined
        ? existing.baseUrl
        : patch.baseUrl === null || patch.baseUrl.trim() === ''
          ? undefined
          : validateOptionalBaseUrl(patch.baseUrl)
    const baseUrlChanged = nextBaseUrl !== existing.baseUrl
    const nextDefaultModel =
      patch.defaultModel === undefined
        ? existing.defaultModel
        : patch.defaultModel === null || patch.defaultModel.trim() === ''
          ? undefined
          : patch.defaultModel.trim()

    const updated = ProviderConfigSchema.parse({
      ...existing,
      displayName:
        patch.displayName !== undefined ? patch.displayName.trim() : existing.displayName,
      ...(nextBaseUrl ? { baseUrl: nextBaseUrl } : { baseUrl: undefined }),
      ...(nextDefaultModel ? { defaultModel: nextDefaultModel } : { defaultModel: undefined }),
      // Changing the endpoint invalidates previous verification until re-tested.
      verifiedBaseUrl: baseUrlChanged ? undefined : existing.verifiedBaseUrl,
      configVersion: existing.configVersion + 1,
      updatedAt: Date.now()
    })
    const next = [...providers]
    next[index] = updated
    this.persist(next)
    return updated
  }

  markVerified(providerId: string, verifiedBaseUrl: string): ProviderConfig {
    const providers = this.list()
    const index = providers.findIndex((entry) => entry.id === providerId)
    if (index === -1) {
      throw new BotProviderError('missing_provider_config', `Provider "${providerId}" not found.`, {
        providerId
      })
    }
    const existing = providers[index]!
    const updated = ProviderConfigSchema.parse({
      ...existing,
      verifiedBaseUrl,
      updatedAt: Date.now()
    })
    const next = [...providers]
    next[index] = updated
    this.persist(next)
    return updated
  }

  delete(
    providerId: string,
    options: { bots?: readonly Pick<Bot, 'id' | 'execution'>[]; executionHostId?: string } = {}
  ): void {
    const providers = this.list()
    const target = providers.find((entry) => entry.id === providerId)
    if (!target) {
      return
    }
    const referencingBotIds = (options.bots ?? [])
      .filter((bot) => {
        const exec = normalizeBotExecutionConfig(bot.execution)
        return exec.authMode === 'provider' && exec.providerId === providerId
      })
      .map((bot) => bot.id)
    if (referencingBotIds.length > 0) {
      throw new BotProviderError(
        'provider_in_use',
        `Cannot delete provider "${target.displayName}" while referenced by ${referencingBotIds.length} bot(s). Unbind those bots first.`,
        { providerId, referencedByBotIds: referencingBotIds }
      )
    }
    this.persist(providers.filter((entry) => entry.id !== providerId))
    this.credentials.delete({
      credentialRef: target.credentialRef,
      executionHostId: options.executionHostId
    })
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
