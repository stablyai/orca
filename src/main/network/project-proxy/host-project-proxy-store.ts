import fs from 'node:fs/promises'
import path from 'node:path'
import {
  normalizeProjectProxySettings,
  type ProjectProxySettings
} from '#shared/network/project-proxy'
import { isENOENT } from '../../filesystem/local-file-io/filesystem-path-containment'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import {
  sealProjectSecretString,
  unsealProjectSecretString,
  writePrivateSecretStoreFile
} from '../../credentials/project-secrets/project-secret-sealing'

type PersistedProjectProxyEntry = {
  /** Base64-encoded encrypted proxy URL; may carry proxy credentials, so it never leaves this host in plaintext. */
  sealedProxyUrl: string
  httpProxyBypassRules: string
  updatedAt: number
}

type PersistedProjectProxyFile = {
  version: 1
  proxies: Record<string, PersistedProjectProxyEntry>
}

export type ProjectProxyCodec = {
  seal: (plainText: string) => Promise<string>
  unseal: (cipherText: string) => string
}

const PROXY_FILE_NAME = 'project-proxy-settings.json'

const defaultCodec: ProjectProxyCodec = {
  seal: sealProjectSecretString,
  unseal: unsealProjectSecretString
}

function emptyFile(): PersistedProjectProxyFile {
  return { version: 1, proxies: {} }
}

/** Host-local private store for per-project proxy settings.
 * Kept out of portable ProjectConfig so credentials never sync across hosts or into the repository. */
export class HostProjectProxyStore {
  private writeQueue: Promise<void> = Promise.resolve()

  constructor(
    private readonly filePath?: string,
    private readonly codec: ProjectProxyCodec = defaultCodec
  ) {}

  private runSerializedWrite<T>(task: () => Promise<T>): Promise<T> {
    const run = this.writeQueue.then(task, task)
    this.writeQueue = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  private getFilePath(): string {
    return this.filePath ?? path.join(getProfileUserDataPath(), PROXY_FILE_NAME)
  }

  private async readFile(): Promise<PersistedProjectProxyFile> {
    let raw: string
    try {
      raw = await fs.readFile(this.getFilePath(), 'utf8')
    } catch (error) {
      // 只有文件确实不存在才从空状态开始；EACCES 等读取失败必须上抛，避免下一次保存覆盖其他项目的配置。
      if (isENOENT(error)) {
        return emptyFile()
      }
      throw error
    }
    try {
      const parsed: unknown = JSON.parse(raw)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const record = parsed as Partial<PersistedProjectProxyFile>
        const rawProxies = record.proxies
        const proxies: Record<string, PersistedProjectProxyEntry> = {}
        if (rawProxies && typeof rawProxies === 'object' && !Array.isArray(rawProxies)) {
          for (const [projectId, entry] of Object.entries(rawProxies)) {
            if (
              entry &&
              typeof entry === 'object' &&
              typeof entry.sealedProxyUrl === 'string' &&
              typeof entry.httpProxyBypassRules === 'string' &&
              typeof entry.updatedAt === 'number'
            ) {
              proxies[projectId] = {
                sealedProxyUrl: entry.sealedProxyUrl,
                httpProxyBypassRules: entry.httpProxyBypassRules,
                updatedAt: entry.updatedAt
              }
            }
          }
        }
        return { version: 1, proxies }
      }
    } catch {
      // 文件内容损坏无法恢复时按空状态处理。
    }
    return emptyFile()
  }

  private async writeFile(data: PersistedProjectProxyFile): Promise<void> {
    await writePrivateSecretStoreFile(this.getFilePath(), JSON.stringify(data, null, 2))
  }

  /** Returns the configured proxy, or null when the project inherits the global proxy. */
  async get(projectId: string): Promise<ProjectProxySettings | null> {
    const data = await this.readFile()
    const entry = data.proxies[projectId]
    if (!entry) {
      return null
    }
    let proxyUrl: string
    try {
      proxyUrl = this.codec.unseal(entry.sealedProxyUrl)
    } catch {
      // 解密失败意味着配置存在但无法加载，不能当作“使用全局代理”静默回退；错误信息不携带密文或凭据。
      console.warn('[project-proxy] could not decrypt the saved proxy URL', { projectId })
      throw new Error('Project proxy: the saved proxy URL could not be decrypted on this host.')
    }
    const normalized = normalizeProjectProxySettings({
      httpProxyUrl: proxyUrl,
      httpProxyBypassRules: entry.httpProxyBypassRules
    })
    if (!normalized.ok) {
      throw new Error(`Project proxy: ${normalized.message}`)
    }
    return normalized.configured ? normalized.settings : null
  }

  /** Validates and saves the proxy; an empty URL clears the project override. */
  set(
    projectId: string,
    input: { httpProxyUrl?: string | null; httpProxyBypassRules?: string | null }
  ): Promise<ProjectProxySettings | null> {
    return this.runSerializedWrite(async () => {
      const normalized = normalizeProjectProxySettings(input)
      if (!normalized.ok) {
        throw new Error(normalized.message)
      }
      const data = await this.readFile()
      if (!normalized.configured) {
        if (!(projectId in data.proxies)) {
          return null
        }
        delete data.proxies[projectId]
        await this.writeFile(data)
        return null
      }
      data.proxies[projectId] = {
        sealedProxyUrl: await this.codec.seal(normalized.settings.httpProxyUrl),
        httpProxyBypassRules: normalized.settings.httpProxyBypassRules,
        updatedAt: Date.now()
      }
      await this.writeFile(data)
      return normalized.settings
    })
  }
}

let sharedProxyStore: HostProjectProxyStore | null = null

export function getHostProjectProxyStore(): HostProjectProxyStore {
  return (sharedProxyStore ??= new HostProjectProxyStore())
}
