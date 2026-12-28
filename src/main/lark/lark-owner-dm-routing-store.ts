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

  private store(appId: string, pending = false): LarkCredentialStore {
    const id = createHash('sha256').update(appId).digest('hex')
    return new LarkCredentialStore(
      `${this.credentialPath}.owner-${id}${pending ? '.confirmation' : ''}`
    )
  }

  async restore(app: LarkAppCredential): Promise<LarkAppCredential> {
    if (app.ownerDmBindingId !== undefined || !app.ownerOpenId) {
      return app
    }
    const pending = await this.store(app.appId, true).getApp(app.appId)
    if (pending && this.sameInstallation(pending, app)) {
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

  private sameInstallation(a: LarkAppCredential, b: LarkAppCredential): boolean {
    return (
      a.installationId === b.installationId &&
      a.ownerOpenId === b.ownerOpenId &&
      a.botId === b.botId &&
      a.region === b.region
    )
  }

  confirmation(appId: string): Promise<LarkAppCredential | null> {
    return this.store(appId, true).getApp(appId)
  }

  prepare(app: LarkAppCredential): Promise<void> {
    return this.writeRecord(this.store(app.appId, true).path, app)
  }

  async complete(app: LarkAppCredential, validate: () => boolean = () => true): Promise<void> {
    await this.save(app)
    const path = this.store(app.appId, true).path
    await inCredentialFileOrder(`${path}.mutation`, () =>
      validate() ? rm(path, { force: true }) : Promise.resolve()
    )
  }

  save(app: LarkAppCredential): Promise<void> {
    return this.writeRecord(this.store(app.appId).path, app)
  }

  private async writeRecord(path: string, app: LarkAppCredential): Promise<void> {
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

  async remove(appId: string, keepConfirmation = false): Promise<void> {
    const path = this.store(appId).path
    await inCredentialFileOrder(`${path}.mutation`, () => rm(path, { force: true }))
    if (!keepConfirmation) {
      const pending = this.store(appId, true).path
      await inCredentialFileOrder(`${pending}.mutation`, () => rm(pending, { force: true }))
    }
  }
}
