import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import * as z from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import {
  getPreferredPairedRuntimeConnection,
  type KnownRuntimeEnvironment
} from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import {
  MAX_SERVER_ADDRESSES,
  PAIRED_ADDRESS_ID,
  parseServerAddress
} from '../../../../shared/remote-runtime/host-catalog/runtime-environment-addresses'
import { listEnvironments } from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import { durableWriteTempPath, writeFileDurable } from '../../../filesystem/durable-file-write'

// Its own file: shipped builds drop fields they don't know when they rewrite the server records.
const ADDRESSES_FILE = 'orca-environment-addresses.json'

const SavedServerAddressesSchema = lazyZodSchema(() =>
  z
    .object({
      /** The server these belong to; one paired again as another server starts over. */
      hostPublicKeyB64: z.string().min(1),
      /** The paired address when this was written; the server may have been paired again since. */
      pairedEndpoint: z.string().refine((endpoint) => URL.canParse(endpoint)),
      /** Best first. The paired address stays in the server record, so its entry has no endpoint. */
      addresses: z
        .array(z.object({ id: z.string().min(1), endpoint: z.string().min(1).optional() }))
        .max(MAX_SERVER_ADDRESSES),
      pinnedId: z.string().nullable()
    })
    .refine(({ addresses, pinnedId }) => {
      const ids = new Set(addresses.map(({ id }) => id))
      return (
        ids.size === addresses.length &&
        ids.has(PAIRED_ADDRESS_ID) &&
        (pinnedId === null || ids.has(pinnedId)) &&
        addresses.every(({ id, endpoint }) =>
          endpoint
            ? id !== PAIRED_ADDRESS_ID && parseServerAddress(endpoint) !== null
            : id === PAIRED_ADDRESS_ID
        )
      )
    })
)

const AddressesFileSchema = lazyZodSchema(() =>
  z.object({ version: z.literal(1), servers: z.record(z.string(), z.unknown()) })
)

export type SavedServerAddresses = z.infer<typeof SavedServerAddressesSchema>

/** A server nobody has given another address. */
export function onlyPairedAddress(environment: KnownRuntimeEnvironment): SavedServerAddresses {
  const { hostPublicKeyB64, endpoint } = getPreferredPairedRuntimeConnection(environment)
  return {
    hostPublicKeyB64,
    pairedEndpoint: endpoint,
    addresses: [{ id: PAIRED_ADDRESS_ID }],
    pinnedId: null
  }
}

const READ_RETRY_DELAYS_MS = [100, 200, 400]

/** Null when nothing was saved yet. Waits out a short failure, such as a virus scanner's lock. */
async function readAddressesFile(userDataPath: string): Promise<string | null> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await readFile(join(userDataPath, ADDRESSES_FILE), 'utf8')
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        return null
      }
      if (attempt >= READ_RETRY_DELAYS_MS.length) {
        throw error
      }
      await delay(READ_RETRY_DELAYS_MS[attempt])
    }
  }
}

/**
 * A damaged file or entry only loses extra addresses; the server keeps its paired one. Throws when
 * the file can't be read now, so that no write replaces what it holds.
 */
export async function readServerAddresses(
  userDataPath: string
): Promise<Map<string, SavedServerAddresses>> {
  const saved = new Map<string, SavedServerAddresses>()
  const text = await readAddressesFile(userDataPath)
  if (text === null) {
    return saved
  }
  let servers: Record<string, unknown>
  try {
    servers = AddressesFileSchema.parse(JSON.parse(text)).servers
  } catch (error) {
    console.warn('[runtime-environments] saved server addresses are damaged:', error)
    return saved
  }
  for (const [environmentId, value] of Object.entries(servers)) {
    const entry = SavedServerAddressesSchema.safeParse(value)
    if (entry.success) {
      saved.set(environmentId, entry.data)
    }
  }
  return saved
}

export async function saveServerAddresses(
  userDataPath: string,
  environmentId: string,
  addresses: SavedServerAddresses
): Promise<void> {
  const saved = await readServerAddresses(userDataPath)
  await writeServerAddresses(userDataPath, saved.set(environmentId, addresses))
}

/** Keeps only servers that are still saved: an address can carry a proxy's secret path. */
export async function writeServerAddresses(
  userDataPath: string,
  saved: ReadonlyMap<string, SavedServerAddresses>
): Promise<void> {
  const environments = new Set((await listEnvironments(userDataPath)).map(({ id }) => id))
  const servers = Object.fromEntries([...saved].filter(([id]) => environments.has(id)))
  const path = join(userDataPath, ADDRESSES_FILE)
  await writeFileDurable(
    durableWriteTempPath(path),
    path,
    JSON.stringify({ version: 1, servers }, null, 2),
    0o600
  )
}
