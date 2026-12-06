import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type {
  AiMemoryGlobalConfig,
  AiMemoryProjectLink,
  AiMemoryProviderConfig,
  AiMemoryProviderId
} from '../../shared/ai-memory/ai-memory-types'
import {
  DEFAULT_AI_MEMORY_PROVIDER_ID,
  getAiMemoryProvider,
  hasAiMemoryProvider
} from './ai-memory-provider-registry'

const CONFIG_FILENAME = 'ai-memory-config.json'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export class AiMemoryConfigStore {
  private cached: AiMemoryGlobalConfig | null = null
  private readonly configPath: string

  constructor(userDataPath: string) {
    this.configPath = path.join(userDataPath, CONFIG_FILENAME)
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
      projectLinks: {}
    }

    try {
      const raw = await readFile(this.configPath, 'utf8')
      const parsed: unknown = JSON.parse(raw)
      if (!isRecord(parsed)) {
        this.cached = fallback
        return fallback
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
          mergedProviders[id] = {
            serverUrl: typeof value.serverUrl === 'string' ? value.serverUrl : base.serverUrl,
            dataDir: typeof value.dataDir === 'string' ? value.dataDir : base.dataDir,
            binaryPath: typeof value.binaryPath === 'string' ? value.binaryPath : base.binaryPath,
            authToken: typeof value.authToken === 'string' ? value.authToken : base.authToken,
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
              linkedAt:
                typeof value.linkedAt === 'string' ? value.linkedAt : new Date().toISOString()
            }
          }
        }
      }

      this.cached = {
        activeProviderId,
        providers: mergedProviders,
        projectLinks
      }
      return this.cached
    } catch {
      this.cached = fallback
      return fallback
    }
  }

  async save(config: AiMemoryGlobalConfig): Promise<AiMemoryGlobalConfig> {
    this.cached = config
    await mkdir(path.dirname(this.configPath), { recursive: true })
    const tempPath = `${this.configPath}.${process.pid}.${Date.now()}.tmp`
    await writeFile(tempPath, `${JSON.stringify(config, null, 2)}\n`, 'utf8')
    await rename(tempPath, this.configPath)
    return config
  }

  async updateConfig(patch: {
    activeProviderId?: AiMemoryProviderId
    providerId?: AiMemoryProviderId
    providerConfig?: Partial<AiMemoryProviderConfig>
  }): Promise<AiMemoryGlobalConfig> {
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

    return this.save({
      ...current,
      activeProviderId: nextActiveId,
      providers: nextProviders
    })
  }

  async setProjectLink(link: AiMemoryProjectLink): Promise<AiMemoryGlobalConfig> {
    const current = await this.load()
    return this.save({
      ...current,
      projectLinks: {
        ...current.projectLinks,
        [link.repoId]: link
      }
    })
  }

  async removeProjectLink(repoId: string): Promise<AiMemoryGlobalConfig> {
    const current = await this.load()
    const nextLinks = { ...current.projectLinks }
    delete nextLinks[repoId]
    return this.save({
      ...current,
      projectLinks: nextLinks
    })
  }
}
