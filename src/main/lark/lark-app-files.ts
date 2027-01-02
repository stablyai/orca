import type * as z from 'zod'
import { larkAppOfKey } from '#shared/connector-bot-lark-contract'
import { CredentialRecordFile } from '../credentials/credential-record-file'
import { CredentialDecryptionError } from '../credentials/integration-credential-file'

type Apps<T> = Record<string, T>
const isOwnServer = (key: string): boolean => Boolean(larkAppOfKey(key).serverAddress)

/**
 * Saved Feishu/Lark apps by `larkAppKey`. Those of a company's own server are in a file of their own:
 * an older Orca on the same folder reads only `apps.enc` and would send their secret to the public one.
 */
export class LarkAppFiles<T extends { appId: string }> {
  private readonly publicApps: CredentialRecordFile<T>
  private readonly ownServerApps: CredentialRecordFile<T>

  constructor(
    readonly path: string,
    schema: z.ZodType<T>
  ) {
    const file = (at: string) => new CredentialRecordFile(at, 'Lark', 'apps', schema)
    this.publicApps = file(path)
    this.ownServerApps = file(`${path.replace(/\.enc$/u, '')}-own-server.enc`)
  }

  serialized<R>(operation: () => Promise<R>): Promise<R> {
    return this.publicApps.serialized(operation)
  }

  async read(): Promise<Apps<T>> {
    return { ...(await this.publicApps.read()), ...(await this.readOwnServerApps()) }
  }

  /** Public apps work on when this file can't be read; the others ask for their login again. */
  private async readOwnServerApps(): Promise<Apps<T>> {
    try {
      return await this.ownServerApps.read()
    } catch (error) {
      if (!(error instanceof CredentialDecryptionError)) {
        throw error
      }
      console.warn('[lark] could not read the logins of own servers', error.message)
      return {}
    }
  }

  /** Writes only the files of the `changed` apps: the other one may just be unreadable for now. */
  async write(apps: Apps<T>, changed: readonly string[]): Promise<void> {
    for (const own of new Set(changed.map(isOwnServer))) {
      const file = own ? this.ownServerApps : this.publicApps
      // Read again: `read` leaves out the apps of a file of own servers that doesn't open.
      const kept = await file.read()
      for (const key of changed.filter((one) => isOwnServer(one) === own)) {
        delete kept[key]
        if (apps[key]) {
          kept[key] = apps[key]
        }
      }
      await file.write(kept)
    }
  }

  private fileOf(key: string): CredentialRecordFile<T> {
    return isOwnServer(key) ? this.ownServerApps : this.publicApps
  }

  /** Saves what `next` makes of the app, if anything, from the same read that is written back. */
  async save<R extends T | null>(key: string, next: (current?: T) => R): Promise<R> {
    if (isOwnServer(key)) {
      // No app can be read while `apps.enc` doesn't open.
      await this.publicApps.read()
    }
    const file = this.fileOf(key)
    const records = await file.read()
    const app = next(records[key])
    if (app) {
      await file.write({ ...records, [key]: app })
    }
    return app
  }

  /** `save`, also over files that don't open; a copy of each is kept. */
  async overwriteWith<R extends T | null>(key: string, next: (current?: T) => R): Promise<R> {
    const { setAside } = isOwnServer(key) ? await this.publicApps.readOrSetAside() : {}
    const file = this.fileOf(key)
    const { records } = await file.readOrSetAside()
    const app = next(records[key])
    if (!app) {
      return app
    }
    await file.write({ ...records, [key]: app }, { sealed: true })
    if (setAside) {
      await this.publicApps.removeSetAside(setAside)
    }
    return app
  }
}
