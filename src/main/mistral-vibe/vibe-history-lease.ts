import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startVibeHistoryChild } from './vibe-history-child'

/** The owner allocates the directory and retains the actual child handle until exit. */
export class VibeHistoryLease {
  readonly home = mkdtemp(join(tmpdir(), 'orca-vibe-history-'))
  private child?: ReturnType<typeof startVibeHistoryChild>
  private releasing?: Promise<void>
  private closed = false

  async start(command: string, env: NodeJS.ProcessEnv) {
    const home = await this.home
    if (this.child || this.closed) {
      throw new Error('Vibe history lease is no longer available')
    }
    return (this.child = startVibeHistoryChild(command, home, env))
  }

  release(immediate = false): Promise<void> {
    this.closed = true
    return (this.releasing ??= this.cleanup(immediate).catch((error: unknown) => {
      this.releasing = undefined
      throw error
    }))
  }

  private async cleanup(immediate: boolean): Promise<void> {
    const home = await this.home
    const remove = () => rm(home, { recursive: true, force: true })
    if (this.child) {
      try {
        await this.child.stop(immediate)
      } catch (error) {
        void this.child.exited
          .then(remove)
          .catch((cause: unknown) =>
            console.warn('[vibe] Could not remove private history copy', cause)
          )
        throw error
      }
    }
    await remove()
  }
}
