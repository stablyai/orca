import { chmod, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type {
  AiMemoryGlobalConfig,
  AiMemoryProjectLink,
  AiMemoryProviderConfig,
  AiMemoryProviderId
} from '../../shared/ai-memory/ai-memory-types'
import { getSecretStore } from '../../shared/secure-storage/secret-store'
import {
  DEFAULT_AI_MEMORY_PROVIDER_ID,
  getAiMemoryProvider,
  hasAiMemoryProvider
} from './ai-memory-provider-registry'

const CONFIG_FILENAME = 'ai-memory-config.json'
const TOKENS_FILENAME = 'ai-memory-tokens.bin'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isEnoent(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
}

const storesByPath = new Map<string, AiMemoryConfigStore>()

export function getSharedAiMemoryConfigStore(userDataPath: string): AiMemoryConfigStore {
  const key = path.resolve(userDataPath)
  const existing = storesByPath.get(key)
  if (existing) {
    return existing
  }
  const store = new AiMemoryConfigStore(key)
  storesByPath.set(key, store)
  return store
}

export class AiMemoryConfigStore {
  private cached: AiMemoryGlobalConfig | null = null
  private readonly configPath: string
  private readonly tokensPath: string
  private mutationQueue: Promise<unknown> = Promise.resolve()

  constructor(userDataPath: string) {
    this.configPath = path.join(userDataPath, CONFIG_FILENAME)
    this.tokensPath = path.join(userDataPath, TOKENS_FILENAME)
  }

  private runSerialized<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.mutationQueue.then(fn, fn)
    this.mutationQueue = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }

  private async readProtectedTokens(): Promise<Record<string, string>> {
    try {
      const raw = await readFile(this.tokensPath)
      if (raw.length === 0) {
        return {}
      }
      const secretStore = getSecretStore()
      let decoded: string
      if (secretStore.isEncryptionAvailable()) {
        try {
          decoded = secretStore.decryptString(raw)
        } catch {
          decoded = raw.toString('utf8')
        }
      } else {
        decoded = raw.toString('utf8')
      }
      const parsed: unknown = JSON.parse(decoded)
      if (!isRecord(parsed)) {
        return {}
      }
      const tokens: Record<string, string> = {}
      for (const [id, value] of Object.entries(parsed)) {
        if (typeof value === 'string' && value.trim()) {
          tokens[id] = value
        }
      }
      return tokens
    } catch (error) {
      if (isEnoent(error)) {
        return {}
      }
      throw error
    }
  }

  private async writeProtectedTokens(tokens: Record<string, string>): Promise<void> {
    const entries = Object.entries(tokens).filter(([, v]) => v.trim().length > 0)
    if (entries.length === 0) {
      try {
        await unlink(this.tokensPath)
      } catch (error) {
        if (!isEnoent(error)) {
          throw error
        }
      }
      return
    }
    const serialized = JSON.stringify(Object.fromEntries(entries))
    const secretStore = getSecretStore()
    const payload = secretStore.isEncryptionAvailable()
      ? secretStore.encryptString(serialized)
      : Buffer.from(serialized, 'utf8')

    await mkdir(path.dirname(this.tokensPath), { recursive: true })
    const tempPath = `${this.tokensPath}.${process.pid}.${Date.now()}.tmp`
    await writeFile(tempPath, payload, { mode: 0o600 })
    try {
      await chmod(tempPath, 0o600)
    } catch {
      // Best-effort on Windows.
    }
    await rename(tempPath, this.tokensPath)
  }

  async load(): Promise<AiMemoryGlobalConfig> {
    if (this.cached) {
      return this.cached
    }
    const defaultProvider = getAiMemoryProvider(DEFAULT_AI_MEMORY_PROVIDER_ID)
    const defaultProviderConfig = await defaultProvider.getDefaultConfig()
    const fallback: AiMemoryGlobalConfig = {
      activeProviderId: DEFAULT_AI_MEMORY_PROVIDER_ID,
      providers: {
        [DEFAULT_AI_MEMORY_PROVIDER_ID]: defaultProviderConfig
      },
      projectLinks: {},
      unlinkedRepoIds: []
    }

    let raw: string
    try {
      raw = await readFile(this.configPath, 'utf8')
    } catch (error) {
      if (isEnoent(error)) {
        this.cached = fallback
        return fallback
      }
      throw error
    }

    const parsed: unknown = JSON.parse(raw)
    if (!isRecord(parsed)) {
      throw new Error(`Invalid AI Memory config format in ${this.configPath}`)
    }

    const protectedTokens = await this.readProtectedTokens()
    const activeProviderId =
      typeof parsed.activeProviderId === 'string' && hasAiMemoryProvider(parsed.activeProviderId)
        ? parsed.activeProviderId
        : DEFAULT_AI_MEMORY_PROVIDER_ID

    const mergedProviders: Record<string, AiMemoryProviderConfig> = {
      ...fallback.providers
    }
    if (isRecord(parsed.providers)) {
      for (const [id, value] of Object.entries(parsed.providers)) {
        if (!isRecord(value)) {
          continue
        }
        const base = mergedProviders[id] ?? defaultProviderConfig
        const legacyToken =
          typeof value.authToken === 'string' && value.authToken.trim()
            ? value.authToken
            : undefined
        mergedProviders[id] = {
          serverUrl: typeof value.serverUrl === 'string' ? value.serverUrl : base.serverUrl,
          dataDir: typeof value.dataDir === 'string' ? value.dataDir : base.dataDir,
          binaryPath: typeof value.binaryPath === 'string' ? value.binaryPath : base.binaryPath,
          authToken: protectedTokens[id] ?? legacyToken ?? base.authToken,
          defaultWorkspace:
            typeof value.defaultWorkspace === 'string' && value.defaultWorkspace.trim()
              ? value.defaultWorkspace
              : base.defaultWorkspace
        }
      }
    }

    const projectLinks: Record<string, AiMemoryProjectLink> = {}
    if (isRecord(parsed.projectLinks)) {
      for (const [repoId, value] of Object.entries(parsed.projectLinks)) {
        if (
          isRecord(value) &&
          typeof value.repoId === 'string' &&
          typeof value.repoPath === 'string' &&
          typeof value.repoName === 'string' &&
          typeof value.providerId === 'string' &&
          typeof value.workspace === 'string' &&
          typeof value.project === 'string'
        ) {
          projectLinks[repoId] = {
            repoId: value.repoId,
            repoPath: value.repoPath,
            repoName: value.repoName,
            providerId: value.providerId,
            workspace: value.workspace,
            project: value.project,
            markerPath: typeof value.markerPath === 'string' ? value.markerPath : undefined,
            linkedAt: typeof value.linkedAt === 'string' ? value.linkedAt : new Date().toISOString()
          }
        }
      }
    }

    const unlinkedRepoIds = Array.isArray(parsed.unlinkedRepoIds)
      ? parsed.unlinkedRepoIds.filter((item): item is string => typeof item === 'string')
      : []

    const loaded: AiMemoryGlobalConfig = {
      activeProviderId,
      providers: mergedProviders,
      projectLinks,
      unlinkedRepoIds
    }
    this.cached = loaded
    return loaded
  }

  private async persistLocked(config: AiMemoryGlobalConfig): Promise<AiMemoryGlobalConfig> {
    const tokens: Record<string, string> = {}
    const sanitizedProviders: Record<string, Omit<AiMemoryProviderConfig, 'authToken'>> = {}
    for (const [id, providerConfig] of Object.entries(config.providers)) {
      if (providerConfig.authToken?.trim()) {
        tokens[id] = providerConfig.authToken.trim()
      }
      const { authToken: _omitted, ...rest } = providerConfig
      sanitizedProviders[id] = rest
    }

    await this.writeProtectedTokens(tokens)
    await mkdir(path.dirname(this.configPath), { recursive: true })
    const tempPath = `${this.configPath}.${process.pid}.${Date.now()}.tmp`
    const diskConfig = {
      activeProviderId: config.activeProviderId,
      providers: sanitizedProviders,
      projectLinks: config.projectLinks,
      unlinkedRepoIds: config.unlinkedRepoIds ?? []
    }
    await writeFile(tempPath, `${JSON.stringify(diskConfig, null, 2)}\n`, 'utf8')
    await rename(tempPath, this.configPath)
    this.cached = config
    return config
  }

  save(config: AiMemoryGlobalConfig): Promise<AiMemoryGlobalConfig> {
    return this.runSerialized(() => this.persistLocked(config))
  }

  updateConfig(patch: {
    activeProviderId?: AiMemoryProviderId
    providerId?: AiMemoryProviderId
    providerConfig?: Partial<AiMemoryProviderConfig>
  }): Promise<AiMemoryGlobalConfig> {
    return this.runSerialized(async () => {
      const current = await this.load()
      const nextActiveId =
        patch.activeProviderId && hasAiMemoryProvider(patch.activeProviderId)
          ? patch.activeProviderId
          : current.activeProviderId

      const targetProviderId = patch.providerId ?? nextActiveId
      const existingProviderConfig =
        current.providers[targetProviderId] ??
        (await getAiMemoryProvider(targetProviderId).getDefaultConfig())

      const nextProviders: Record<string, AiMemoryProviderConfig> = {
        ...current.providers,
        [targetProviderId]: {
          ...existingProviderConfig,
          ...patch.providerConfig
        }
      }

      return this.persistLocked({
        ...current,
        activeProviderId: nextActiveId,
        providers: nextProviders
      })
    })
  }

  setProjectLink(link: AiMemoryProjectLink): Promise<AiMemoryGlobalConfig> {
    return this.runSerialized(async () => {
      const current = await this.load()
      const nextUnlinked = (current.unlinkedRepoIds ?? []).filter((id) => id !== link.repoId)
      return this.persistLocked({
        ...current,
        projectLinks: {
          ...current.projectLinks,
          [link.repoId]: link
        },
        unlinkedRepoIds: nextUnlinked
      })
    })
  }

  removeProjectLink(repoId: string): Promise<AiMemoryGlobalConfig> {
    return this.runSerialized(async () => {
      const current = await this.load()
      const nextLinks = { ...current.projectLinks }
      delete nextLinks[repoId]
      const unlinkedSet = new Set(current.unlinkedRepoIds ?? [])
      unlinkedSet.add(repoId)
      return this.persistLocked({
        ...current,
        projectLinks: nextLinks,
        unlinkedRepoIds: [...unlinkedSet]
      })
    })
  }
}
