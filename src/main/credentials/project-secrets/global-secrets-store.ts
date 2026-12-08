import fs from 'node:fs/promises'
import path from 'node:path'
import type { ProjectSecretDeclaration } from '../../../shared/project/project-config-types'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { writePrivateSecretStoreFile } from './project-secret-sealing'

export type GlobalSecretsConfig = {
  version: 1
  envVars: Record<string, string>
  secretDeclarations: ProjectSecretDeclaration[]
}

const GLOBAL_SECRETS_FILE = 'global-secrets-config.json'

function emptyConfig(): GlobalSecretsConfig {
  return { version: 1, envVars: {}, secretDeclarations: [] }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseDeclaration(raw: unknown): ProjectSecretDeclaration | null {
  if (!isRecord(raw) || typeof raw.name !== 'string' || !raw.name.trim()) {
    return null
  }
  return {
    name: raw.name.trim(),
    ...(typeof raw.description === 'string' ? { description: raw.description } : {}),
    ...(typeof raw.required === 'boolean' ? { required: raw.required } : {}),
    ...(raw.stage === 'build' || raw.stage === 'runtime' || raw.stage === 'both'
      ? { stage: raw.stage }
      : {}),
    ...(raw.agentExposure === 'direct' || raw.agentExposure === 'sealed'
      ? { agentExposure: raw.agentExposure }
      : {})
  }
}

export class GlobalSecretsConfigStore {
  private writeQueue: Promise<void> = Promise.resolve()

  constructor(private readonly filePath?: string) {}

  private getFilePath(): string {
    return this.filePath ?? path.join(getProfileUserDataPath(), GLOBAL_SECRETS_FILE)
  }

  private runSerialized<T>(task: () => Promise<T>): Promise<T> {
    const run = this.writeQueue.then(task, task)
    this.writeQueue = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  async read(): Promise<GlobalSecretsConfig> {
    let raw: string
    try {
      raw = await fs.readFile(this.getFilePath(), 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        return emptyConfig()
      }
      throw error
    }
    const parsed: unknown = JSON.parse(raw)
    if (!isRecord(parsed)) {
      throw new Error('Global secrets config must be a JSON object')
    }
    const envVars: Record<string, string> = {}
    if (isRecord(parsed.envVars)) {
      for (const [key, val] of Object.entries(parsed.envVars)) {
        if (typeof val === 'string') {
          envVars[key] = val
        }
      }
    }
    const secretDeclarations = Array.isArray(parsed.secretDeclarations)
      ? parsed.secretDeclarations
          .map(parseDeclaration)
          .filter((item): item is ProjectSecretDeclaration => item !== null)
      : []
    return { version: 1, envVars, secretDeclarations }
  }

  saveEnvVars(envVars: Record<string, string>): Promise<GlobalSecretsConfig> {
    return this.runSerialized(async () => {
      const current = await this.read()
      const next: GlobalSecretsConfig = { ...current, envVars: { ...envVars } }
      await writePrivateSecretStoreFile(this.getFilePath(), JSON.stringify(next, null, 2))
      return next
    })
  }

  saveSecretDeclarations(
    secretDeclarations: ProjectSecretDeclaration[]
  ): Promise<GlobalSecretsConfig> {
    return this.runSerialized(async () => {
      const current = await this.read()
      const next: GlobalSecretsConfig = { ...current, secretDeclarations: [...secretDeclarations] }
      await writePrivateSecretStoreFile(this.getFilePath(), JSON.stringify(next, null, 2))
      return next
    })
  }
}

let sharedGlobalStore: GlobalSecretsConfigStore | null = null

export function getGlobalSecretsConfigStore(): GlobalSecretsConfigStore {
  return (sharedGlobalStore ??= new GlobalSecretsConfigStore())
}
