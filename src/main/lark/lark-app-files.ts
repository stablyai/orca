import type * as z from 'zod'
import { larkAppOfKey } from '#shared/connector-bot-lark-contract'
import { writeSealedConnectorCredentials } from '../connector-cloud/local-connector-host-lifecycle'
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
      const kept = Object.entries(apps).filter(([key]) => isOwnServer(key) === own)
      await (own ? this.ownServerApps : this.publicApps).write(Object.fromEntries(kept))
    }
  }

  /** Saves `app` when `apps.enc` can't be read, which is lost with it. */
  async overwriteWith(app: T): Promise<void> {
    const own = isOwnServer(app.appId)
    const apps = { ...(own ? await this.readOwnServerApps() : {}), [app.appId]: app }
    const { path } = own ? this.ownServerApps : this.publicApps
    await writeSealedConnectorCredentials('Lark', path, JSON.stringify({ version: 1, apps }))
    if (own) {
      await this.publicApps.write({})
    }
  }
}
