import { readFile } from 'node:fs/promises'
import type { KeepChangesStatus } from '#shared/updater/keep-changes-update'
import { durableWriteTempPath, writeFileDurable } from '../../filesystem/durable-file-write'
import type { OwnCommit } from './own-commits'

/** One update, saved after every step so a quit or crash can pick it up again. */
export type Job = {
  version: string
  /** The app it was started from. A newer build of the user's can hold more changes. */
  app: string
  checkout: string
  withoutUncommitted: boolean
  folder: string
  branch: string
  /** Null until the release is fetched and the folder exists. */
  commits: OwnCommit[] | null
  /** Everything reachable from these commits is official. */
  official: string[]
  /** The user's own branch when its commits were listed. */
  carried?: string
  applied: number
  alreadyOfficial: string[]
  /** HEAD before the commit that is being applied. */
  headBefore?: string
  builtVersion?: string
}

export type Saved = {
  status: KeepChangesStatus
  job: Job | null
  previous: { version: string; path: string } | null
  /** A switch in progress, or one that has not been confirmed by the app it opened. */
  pendingSwitch: { version: string; keep: string; from: string; wentBack: boolean } | null
}

export const EMPTY_STATE: Saved = {
  status: { phase: 'idle' },
  job: null,
  previous: null,
  pendingSwitch: null
}

/** Packaged, with nothing left but to switch or to add commits made since. */
export function awaitsSwitch({ status, job }: Saved): boolean {
  const outdated = status.phase === 'stopped' && status.problem === 'outdated'
  return !!job?.commits && (status.phase === 'ready' || outdated)
}

export class UpdateStateFile {
  private lastWrite: Promise<void> = Promise.resolve()

  constructor(private readonly path: string) {}

  async read(): Promise<Saved> {
    try {
      return { ...EMPTY_STATE, ...JSON.parse(await readFile(this.path, 'utf8')) }
    } catch {
      return { ...EMPTY_STATE }
    }
  }

  write(saved: Saved): void {
    const text = JSON.stringify(saved, null, 2)
    this.lastWrite = this.lastWrite
      .catch(() => undefined)
      .then(() => writeFileDurable(durableWriteTempPath(this.path), this.path, text, 0o600))
    this.lastWrite.catch((error: unknown) =>
      console.error('[keep-changes] Could not save the update:', error)
    )
  }

  /** Rejects when the latest state is not on disk. */
  flush(): Promise<void> {
    return this.lastWrite
  }
}
