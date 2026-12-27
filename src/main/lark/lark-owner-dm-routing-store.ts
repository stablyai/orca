import { inCredentialFileOrder } from '../credentials/credential-file-io'
import {
  writeEncryptedCredential,
  restrictCredentialFileToOwner
} from '../credentials/integration-credential-file'
import { createHash } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { LarkCredentialStore, type LarkAppCredential } from './lark-credential-store'

// Older builds rewrite apps.enc without these fields; keep the pairing record outside their schema.
export class LarkOwnerDmRoutingStore {
  constructor(private readonly credentialPath: string) {}

  private store(appId: string): LarkCredentialStore {
    const id = createHash('sha256').update(appId).digest('hex')
    return new LarkCredentialStore(`${this.credentialPath}.owner-${id}`)
  }

  async restore(app: LarkAppCredential): Promise<LarkAppCredential> {
    if (app.ownerDmBindingId !== undefined || !app.ownerOpenId) {
      return app
    }
    const record = await this.store(app.appId).getApp(app.appId)
    if (
      !record ||
      record.installationId !== app.installationId ||
      record.ownerOpenId !== app.ownerOpenId ||
      record.botId !== app.botId ||
      record.region !== app.region
    ) {
      return app
    }
    return {
      ...app,
      ownerDmBindingId: record.ownerDmBindingId,
      ownerDmSelection: record.ownerDmSelection,
      ownerDmRevision: record.ownerDmRevision
    }
  }

  async save(app: LarkAppCredential): Promise<void> {
    const path = this.store(app.appId).path
    await inCredentialFileOrder(`${path}.mutation`, async () => {
      await writeEncryptedCredential(
        'Lark',
        path,
        JSON.stringify({
          version: 1,
          apps: { [app.appId]: { ...app, appSecret: 'routing-record-not-a-credential' } }
        })
      )
      await restrictCredentialFileToOwner(path)
    })
  }

  async remove(appId: string): Promise<void> {
    const path = this.store(appId).path
    await inCredentialFileOrder(`${path}.mutation`, () => rm(path, { force: true }))
  }
}
