// Where saved Feishu/Lark apps are: public ones in `apps.enc`, those of a company's own server beside it.
import { readFile, rm } from 'node:fs/promises'
import * as z from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { credentialFileIsAbsent, writeCredentialEnvelope } from '../credentials/credential-file-io'
import { CredentialRecordFile } from '../credentials/credential-record-file'
import { CredentialDecryptionError } from '../credentials/integration-credential-file'
import { writeSealedConnectorCredentials } from '../connector-cloud/local-connector-host-lifecycle'

type SavedApp = { appId: string; serverAddress?: string }
type Apps<T> = Record<string, T>

const AddressesSchema = lazyZodSchema(() => z.record(z.string(), z.string()))
const beside = (path: string, extension: string): string =>
  `${path.replace(/\.enc$/u, '')}-own-server.${extension}`

/**
 * An older Orca on the same folder reads only `apps.enc` and knows no address: an app with one kept
 * there would send its secret to the public server.
 */
export class LarkAppFiles<T extends SavedApp> {
  private readonly publicApps: CredentialRecordFile<T>
  private readonly ownServerApps: CredentialRecordFile<T>

  constructor(
    readonly path: string,
    schema: z.ZodType<T>
  ) {
    this.publicApps = new CredentialRecordFile(path, 'Lark', 'apps', schema)
    this.ownServerApps = new CredentialRecordFile(beside(path, 'enc'), 'Lark', 'apps', schema)
  }

  serialized<R>(operation: () => Promise<R>): Promise<R> {
    return this.publicApps.serialized(operation)
  }

  async read(): Promise<Apps<T>> {
    return { ...(await this.publicApps.read()), ...(await this.ownServerApps.read()) }
  }

  /** `apps.enc` first: an app that gets an address has to be out of it before it is anywhere else. */
  async write(apps: Apps<T>): Promise<void> {
    const { shared, own } = split(apps)
    await this.publicApps.write(shared)
    await this.writeAddresses(own)
    await this.ownServerApps.write(own)
  }

  /** Saves one app when a file can't be read; what the other file still holds stays. */
  async overwriteWith(app: T): Promise<void> {
    const readable = async (file: CredentialRecordFile<T>): Promise<Apps<T>> => {
      try {
        return await file.read()
      } catch (error) {
        if (error instanceof CredentialDecryptionError) {
          return {}
        }
        throw error
      }
    }
    const kept = { ...(await readable(this.publicApps)), ...(await readable(this.ownServerApps)) }
    const { shared, own } = split({ ...kept, [app.appId]: app })
    const seal = (file: CredentialRecordFile<T>, apps: Apps<T>): Promise<void> =>
      Object.keys(apps).length > 0
        ? writeSealedConnectorCredentials('Lark', file.path, JSON.stringify({ version: 1, apps }))
        : file.write(apps)
    // The one that takes the app first: with no secret store it throws before anything is removed.
    if (app.serverAddress) {
      await this.writeAddresses(own)
      await seal(this.ownServerApps, own)
      await seal(this.publicApps, shared)
    } else {
      await seal(this.publicApps, shared)
      await seal(this.ownServerApps, own)
      await this.writeAddresses(own)
    }
  }

  /** Unencrypted, so that a secret typed again while the logins can't be read goes to the same server. */
  private async writeAddresses(own: Apps<T>): Promise<void> {
    const path = beside(this.path, 'json')
    const addresses = Object.values(own).map((app) => [app.appId, app.serverAddress])
    await (addresses.length > 0
      ? writeCredentialEnvelope(path, JSON.stringify(Object.fromEntries(addresses)))
      : rm(path, { force: true }))
  }
}

function split<T extends SavedApp>(apps: Apps<T>): { shared: Apps<T>; own: Apps<T> } {
  const entries = Object.entries(apps)
  return {
    shared: Object.fromEntries(entries.filter(([, app]) => !app.serverAddress)),
    own: Object.fromEntries(entries.filter(([, app]) => app.serverAddress))
  }
}

/** The address an app was saved with, also when its login can't be read; throws when that is unsure. */
export async function savedLarkServerAddress(
  path: string,
  appId: string
): Promise<string | undefined> {
  if (await credentialFileIsAbsent(beside(path, 'enc'))) {
    return undefined
  }
  try {
    return AddressesSchema.parse(JSON.parse(await readFile(beside(path, 'json'), 'utf-8')))[appId]
  } catch {
    throw new CredentialDecryptionError('Lark')
  }
}
