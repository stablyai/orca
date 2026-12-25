// A small JSON file next to the Composio key. A corrupt one is kept aside when the next change starts
// a new file; one that can't be read is never replaced, as that would drop what it holds.
import { mkdir, readFile, rename } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { z } from 'zod'
import { isFileMissing } from '../../shared/errors/errno-code'
import { durableWriteTempPath, writeFileDurable } from '../filesystem/durable-file-write'

export class ComposioSavedFile<T> {
  private lane: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly path: string,
    private readonly schema: z.ZodType<T>,
    private readonly empty: T
  ) {}

  /** What the file holds, empty when it's missing or corrupt; throws when it can't be read. */
  async read(): Promise<T> {
    await this.lane
    return (await this.load()).held
  }

  /** Changes what the file holds, one change at a time; null leaves it as it is. */
  update(change: (held: T) => T | null): Promise<void> {
    const run = this.lane.then(async () => {
      const { held, corrupt } = await this.load()
      const next = change(held)
      if (next === null) {
        return
      }
      if (corrupt) {
        await rename(this.path, `${this.path}.corrupt-${Date.now()}`)
      }
      await mkdir(dirname(this.path), { recursive: true })
      await writeFileDurable(
        durableWriteTempPath(this.path),
        this.path,
        `${JSON.stringify(next)}\n`,
        0o600
      )
    })
    this.lane = run.catch(() => undefined)
    return run
  }

  private async load(): Promise<{ held: T; corrupt: boolean }> {
    let contents: string
    try {
      contents = await readFile(this.path, 'utf8')
    } catch (error) {
      if (isFileMissing(error)) {
        return { held: this.empty, corrupt: false }
      }
      throw error
    }
    try {
      return { held: this.schema.parse(JSON.parse(contents)), corrupt: false }
    } catch {
      return { held: this.empty, corrupt: true }
    }
  }
}
