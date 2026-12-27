/** Keeps this app version's guest helpers on the desktop as gzip, which every host can unpack without Node. */
import { createReadStream, createWriteStream } from 'node:fs'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { createGzip } from 'node:zlib'
import { z } from 'zod'
import { GUEST_HELPERS_ASSET } from '../../../shared/runtime/guest-program'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { guestHelpersFileSelection } from '../../bun-runtime/linux-server-selection'
import { createReleaseFileStore } from '../../bun-runtime/release-file-store'

const PACKED = 'guest-helpers.gz'
const RECORD = 'guest-helpers.json'
const MIB = 1024 * 1024

const RecordSchema = lazyZodSchema(() =>
  z.object({
    appVersion: z.string().regex(/^[\w.+-]+$/u),
    packedBytes: z.number().int().positive(),
    unpackedBytes: z.number().int().positive(),
    unpackedSha256: z.string().regex(/^[a-f0-9]{64}$/u)
  })
)

export type GuestHelpersFile = z.infer<typeof RecordSchema> & { path: string }

const store = createReleaseFileStore({
  dirName: 'guest-helpers',
  asset: `${GUEST_HELPERS_ASSET}.zst`,
  urlEnv: 'ORCA_GUEST_HELPERS_URL',
  // About twice today's sizes (33 MB packed, 81 MB unpacked).
  limits: { packed: 60 * MIB, unpacked: 150 * MIB, free: 512 * MIB },
  isWanted: () => guestHelpersFileSelection() === 'on',
  describe: async ({ staging, unpackedPath, unpackedSha256, appVersion, signal }) => {
    const packed = join(staging, PACKED)
    await pipeline(createReadStream(unpackedPath), createGzip(), createWriteStream(packed), {
      signal
    })
    await writeFile(
      join(staging, RECORD),
      JSON.stringify({
        appVersion,
        packedBytes: (await stat(packed)).size,
        unpackedBytes: (await stat(unpackedPath)).size,
        unpackedSha256
      } satisfies z.infer<typeof RecordSchema>)
    )
  }
})

export const downloadGuestHelpers = store.download
/** For a copy whose bytes a host refused; the next relay start downloads it again. */
export const removeGuestHelpers = store.remove
/** Deletes the download once every switch that uses it is off for good. */
export function removeUnwantedGuestHelpers(): void {
  if (guestHelpersFileSelection() === 'leave') {
    void store.removeAll().catch(() => {})
  }
}

export async function findGuestHelpers(): Promise<GuestHelpersFile | null> {
  const dir = store.versionDir()
  try {
    const record = RecordSchema.parse(JSON.parse(await readFile(join(dir, RECORD), 'utf8')))
    const path = join(dir, PACKED)
    return (await stat(path)).size === record.packedBytes ? { ...record, path } : null
  } catch {
    return null
  }
}
