import { readFile, unlink } from 'node:fs/promises'
import * as z from 'zod'
import {
  DINGTALK_APP_IN_USE,
  DingTalkCredentialsSchema
} from '../../shared/connector-bot-dingtalk-contract'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { writeSealedConnectorCredentials } from '../connector-cloud/local-connector-host-lifecycle'
import { inCredentialFileOrder } from '../credentials/credential-file-io'
import {
  CredentialDecryptionError,
  readStoredCredentialToken
} from '../credentials/integration-credential-file'

const DingTalkAppSchema = lazyZodSchema(() =>
  DingTalkCredentialsSchema.extend({
    botId: z.string().min(1),
    installationId: z.uuid(),
    robotName: z.string().max(128).optional(),
    ownerStaffId: z.string().min(1).max(128).optional()
  })
)

const DingTalkStoreSchema = lazyZodSchema(() =>
  z.object({ version: z.literal(1), apps: z.array(DingTalkAppSchema) })
)

export type DingTalkApp = z.infer<typeof DingTalkAppSchema>

export class DingTalkCredentialStore {
  constructor(readonly path: string) {}

  list(): Promise<DingTalkApp[]> {
    return inCredentialFileOrder(`${this.path}.mutation`, () => this.read())
  }

  overwriteWithApp(app: DingTalkApp | null): Promise<void> {
    return inCredentialFileOrder(`${this.path}.mutation`, async () => {
      try {
        await this.read()
      } catch (error) {
        if (!(error instanceof CredentialDecryptionError)) {
          throw error
        }
        await this.write(app ? [app] : [])
      }
    })
  }

  put(candidate: DingTalkApp) {
    return this.mutate((apps) => {
      const { clientId, botId } = candidate
      const index = apps.findIndex((app) => app.clientId === clientId || app.botId === botId)
      const old = apps[index]
      if (old && (old.botId !== botId || old.clientId !== clientId)) {
        throw new Error(DINGTALK_APP_IN_USE)
      }
      const next = {
        ...candidate,
        installationId: old?.installationId ?? candidate.installationId,
        robotName: candidate.robotName ?? old?.robotName,
        ownerStaffId: old?.ownerStaffId ?? candidate.ownerStaffId
      }
      apps.splice(index === -1 ? apps.length : index, old ? 1 : 0, next)
      return { old: old?.installationId === candidate.installationId ? undefined : old, next }
    })
  }

  mutate<T>(update: (apps: DingTalkApp[]) => T): Promise<T> {
    return inCredentialFileOrder(`${this.path}.mutation`, async () => {
      const apps = await this.read()
      const result = update(apps)
      await this.write(apps)
      return result
    })
  }

  private async write(apps: DingTalkApp[]): Promise<void> {
    if (apps.length > 0) {
      const store = DingTalkStoreSchema.parse({ version: 1, apps })
      await writeSealedConnectorCredentials('DingTalk', this.path, JSON.stringify(store))
    } else {
      await unlink(this.path).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') {
          throw error
        }
      })
    }
  }

  private async read(): Promise<DingTalkApp[]> {
    let raw: Buffer
    try {
      raw = await readFile(this.path)
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        return []
      }
      throw error
    }
    try {
      const token = await readStoredCredentialToken('DingTalk', raw)
      return DingTalkStoreSchema.parse(JSON.parse(token ?? '')).apps
    } catch {
      throw new CredentialDecryptionError('DingTalk')
    }
  }
}
