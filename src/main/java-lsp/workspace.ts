import { randomUUID } from 'node:crypto'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import type { JavaOwner } from './owner'

export class JavaWorkspace {
  private root = ''
  private pending: Promise<void>
  private stopping = false

  constructor(
    private readonly config: string,
    private readonly owner: Pick<JavaOwner, 'select'>,
    private readonly refresh: () => void
  ) {
    this.pending = this.load()
  }

  private async load(): Promise<void> {
    try {
      this.root = await readFile(this.config, 'utf8')
      await this.owner.select(this.root)
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
        console.error('Could not load Java workspace settings', error)
      }
    }
  }

  async status(): Promise<string> {
    await this.pending
    if (this.stopping) {
      throw new Error('Java workspace is shutting down')
    }
    return this.root
  }

  async select(next: string): Promise<string> {
    if (this.stopping) {
      throw new Error('Java workspace is shutting down')
    }
    const change = this.pending.then(async () => {
      const temp = `${this.config}.${randomUUID()}`
      try {
        await writeFile(temp, next, { mode: 0o600, flag: 'wx' })
        await rename(temp, this.config)
      } catch (error) {
        await rm(temp, { force: true })
        throw error
      }
      this.root = next
      await this.owner.select(next)
      if (!this.stopping) {
        this.refresh()
      }
    })
    // A failed write rejects its own caller without poisoning later selections.
    this.pending = change.catch(() => undefined)
    await change
    return next
  }

  async stop(): Promise<void> {
    this.stopping = true
    await this.pending
    await this.owner.select('')
  }
}
