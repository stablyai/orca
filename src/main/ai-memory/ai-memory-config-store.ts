import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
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
const SEALED_ENC_PREFIX = 'enc:'
const SEALED_PLAIN_PREFIX = 'plain:'

function sealAuthToken(token: string): string {
  const secretStore = getSecretStore()
  if (secretStore.isEncryptionAvailable()) {
    return `${SEALED_ENC_PREFIX}${secretStore.encryptString(token).toString('base64')}`
  }
  return `${SEALED_PLAIN_PREFIX}${Buffer.from(token, 'utf8').toString('base64')}`
}

function unsealAuthToken(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || !raw.trim()) {
    return undefined
  }
  if (raw.startsWith(SEALED_ENC_PREFIX)) {
    const secretStore = getSecretStore()
    if (!secretStore.isEncryptionAvailable()) {
      return undefined
    }
    try {
      const decrypted = secretStore.decryptString(
        Buffer.from(raw.slice(SEALED_ENC_PREFIX.length), 'base64')
      )
      return decrypted.trim() || undefined
    } catch {
      return undefined
    }
  }
  if (raw.startsWith(SEALED_PLAIN_PREFIX)) {
    const decoded = Buffer.from(raw.slice(SEALED_PLAIN_PREFIX.length), 'base64').toString('utf8')
    return decoded.trim() || undefined
  }
  return undefined
}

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
  private preservedSealedTokens = new Map<string, { sealedToken: string; serverUrl: string }>()
  private readonly configPath: string
  private mutationQueue: Promise<unknown> = Promise.resolve()

  constructor(userDataPath: string) {
    this.configPath = path.join(userDataPath, CONFIG_FILENAME)
  }

  private runSerialized<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.mutationQueue.then(fn, fn)
    this.mutationQueue = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }

  load(): Promise<AiMemoryGlobalConfig> {
    if (this.cached) {
      return Promise.resolve(this.cached)
    }
    return this.runSerialized(() => this.loadUnlocked())
  }

  private async loadUnlocked(): Promise<AiMemoryGlobalConfig> {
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
        const resolvedServerUrl =
          typeof value.serverUrl === 'string' ? value.serverUrl : base.serverUrl
        const rawSealed =
          typeof value.sealedAuthToken === 'string' && value.sealedAuthToken.trim()
            ? value.sealedAuthToken
            : undefined
        const sealedToken = unsealAuthToken(rawSealed)
        if (rawSealed && !sealedToken) {
          this.preservedSealedTokens.set(id, {
            sealedToken: rawSealed,
            serverUrl: resolvedServerUrl
          })
        } else {
          this.preservedSealedTokens.delete(id)
        }
        const legacyToken =
          typeof value.authToken === 'string' && value.authToken.trim()
            ? value.authToken
            : undefined
        mergedProviders[id] = {
          serverUrl: resolvedServerUrl,
          dataDir: typeof value.dataDir === 'string' ? value.dataDir : base.dataDir,
          binaryPath: typeof value.binaryPath === 'string' ? value.binaryPath : base.binaryPath,
          authToken: sealedToken ?? legacyToken ?? base.authToken,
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
    const sanitizedProviders: Record<
      string,
      Omit<AiMemoryProviderConfig, 'authToken'> & { sealedAuthToken?: string }
    > = {}
    const nextPreserved = new Map(this.preservedSealedTokens)
    for (const [id, providerConfig] of Object.entries(config.providers)) {
      const { authToken, ...rest } = providerConfig
      const trimmedToken = authToken?.trim()
      const preserved = nextPreserved.get(id)
      if (trimmedToken) {
        nextPreserved.delete(id)
        sanitizedProviders[id] = { ...rest, sealedAuthToken: sealAuthToken(trimmedToken) }
      } else if (authToken === '' || !preserved || preserved.serverUrl !== rest.serverUrl) {
        nextPreserved.delete(id)
        sanitizedProviders[id] = rest
      } else {
        sanitizedProviders[id] = { ...rest, sealedAuthToken: preserved.sealedToken }
      }
    }

    await mkdir(path.dirname(this.configPath), { recursive: true })
    const tempPath = `${this.configPath}.${process.pid}.${Date.now()}.tmp`
    const diskConfig = {
      activeProviderId: config.activeProviderId,
      providers: sanitizedProviders,
      projectLinks: config.projectLinks,
      unlinkedRepoIds: config.unlinkedRepoIds ?? []
    }
    await writeFile(tempPath, `${JSON.stringify(diskConfig, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600
    })
    try {
      await chmod(tempPath, 0o600)
    } catch {
      // Best-effort on Windows.
    }
    await rename(tempPath, this.configPath)
    this.preservedSealedTokens = nextPreserved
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
      const current = await this.loadUnlocked()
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
      const current = await this.loadUnlocked()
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
      const current = await this.loadUnlocked()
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
