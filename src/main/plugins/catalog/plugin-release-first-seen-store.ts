import { mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { errnoCodeOrUnknown } from '../../../shared/errors/errno-code'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { writePluginFileAtomically } from '../installation/plugin-atomic-file-write'

const firstSeenSchema = lazyZodSchema(() =>
  z.record(
    z.string().max(256),
    z.object({ release: z.string().max(512), firstSeenAt: z.number().finite().nonnegative() })
  )
)

/**
 * When this Orca first saw each plugin's newest catalog release. Why local: catalogs carry no
 * listed-at time, and the auto-update hold-back must survive restarts so takedowns get time to land.
 */
export class PluginReleaseFirstSeenStore {
  private readonly filePath: string
  private cache: z.infer<typeof firstSeenSchema> | null = null
  /** Read failed for a reason other than absence (EACCES, EIO, ...). The original error is retained so
   *  a later diagnosis does not lose the errno; the write side refuses to publish over it. */
  private unreadable = false
  private readError: unknown = null

  constructor(pluginsDataDir: string) {
    this.filePath = join(pluginsDataDir, 'plugin-release-first-seen.json')
  }

  /** The first time `release` was seen for this plugin, recording `now` when it is new. */
  async firstSeen(pluginKey: string, release: string, now: number): Promise<number> {
    const records = await this.read()
    const known = records[pluginKey]
    if (known?.release === release) {
      return known.firstSeenAt
    }
    if (this.unreadable) {
      console.warn(
        `[plugin-release-first-seen] refusing to overwrite unreadable store at ${this.filePath} (${errnoCodeOrUnknown(this.readError)}); existing records are kept.`
      )
      return known?.firstSeenAt ?? now
    }
    records[pluginKey] = { release, firstSeenAt: now }
    await mkdir(dirname(this.filePath), { recursive: true })
    await writePluginFileAtomically(this.filePath, `${JSON.stringify(records, null, 2)}\n`)
    return now
  }

  private async read(): Promise<z.infer<typeof firstSeenSchema>> {
    if (!this.cache) {
      let raw: string | null = null
      try {
        raw = await readFile(this.filePath, 'utf8')
      } catch (error) {
        // Definitive absence (ENOENT/ENOTDIR) is a blank store; anything else is kept off-limits for
        // writing. The original error is stored verbatim so the errno survives into the warning.
        if (!isDefinitiveAbsence(error)) {
          this.unreadable = true
          this.readError = error
        }
        this.cache = {}
        return this.cache
      }
      const parsed = raw ? firstSeenSchema.safeParse(safeJson(raw)) : null
      // Why reset on damage: a lost record only restarts that release's hold-back.
      this.cache = parsed?.success ? parsed.data : {}
    }
    return this.cache
  }
}

function safeJson(raw: string): unknown {
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}
