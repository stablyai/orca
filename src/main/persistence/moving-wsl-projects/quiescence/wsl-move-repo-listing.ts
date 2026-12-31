import { mapWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import type { GitWorktreeInfo } from '#shared/worktree/types'
import { listWorktreeGraphSharedStrict } from '../../../git/worktrees/catalog/worktree-scan-cache'
import { areWorktreePathsEqual } from '../../../git/worktrees/catalog/worktree-path-comparison'
import type { WorktreeProofAccess } from '../../../workspaces/removal/worktree-orphan-gitdir-proof'

// Why: each read can spawn wsl.exe.
const REAL_PATH_CONCURRENCY = 4

/** One strict Git listing of a project, read once for all its leftover folders. */
export class RepoListing {
  private listed: Promise<GitWorktreeInfo[]> | undefined
  private real: Promise<(string | null)[]> | undefined

  constructor(
    private readonly repoPath: string,
    private readonly gitOptions: { wslDistro?: string },
    private readonly access: Pick<WorktreeProofAccess, 'realPath'>
  ) {}

  /** Strict: a failed scan rejects, and create preparations count as listed. */
  private rows(): Promise<GitWorktreeInfo[]> {
    this.listed ??= listWorktreeGraphSharedStrict(this.repoPath, this.gitOptions).then((rows) => {
      if (rows.length === 0) {
        throw new Error('git listed no worktrees')
      }
      return rows
    })
    return this.listed
  }

  async paths(): Promise<string[]> {
    return (await this.rows()).map((row) => row.path)
  }

  async isBare(path: string): Promise<boolean> {
    return (await this.rows()).some((row) => row.path === path && row.isBare)
  }

  /** The listed path that is `realPath` under any spelling, or null. */
  async pathOf(realPath: string): Promise<string | null> {
    const paths = await this.paths()
    this.real ??= mapWithConcurrency(paths, REAL_PATH_CONCURRENCY, (path) =>
      this.access.realPath(path).catch((error: unknown) => {
        // Git still lists a worktree whose folder is gone.
        if (isDefinitiveAbsence(error)) {
          return null
        }
        throw error
      })
    )
    const real = await this.real
    return (
      paths.find((_, index) => {
        const candidate = real[index]
        return candidate !== null && areWorktreePathsEqual(candidate, realPath)
      }) ?? null
    )
  }
}
