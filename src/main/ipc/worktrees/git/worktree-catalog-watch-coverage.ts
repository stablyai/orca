import { normalizeWatchKey } from '../creation/worktree-base-directory-watch-targets'

const coverage = new Map<string, number>()
let nextToken = 0

export function armWorktreeCatalogWatchCoverage(commonDir: string): number {
  const token = ++nextToken
  coverage.set(normalizeWatchKey(commonDir), token)
  return token
}

export function dropWorktreeCatalogWatchCoverage(commonDir: string, token: number): void {
  const key = normalizeWatchKey(commonDir)
  if (coverage.get(key) === token) {
    coverage.delete(key)
  }
}

export function readWorktreeCatalogWatchCoverage(commonDir: string): number | undefined {
  return coverage.get(normalizeWatchKey(commonDir))
}

export function createWorktreeCatalogWatchCoverage(commonDir: string): {
  arm: () => void
  drop: () => void
} {
  let token: number | undefined
  return {
    arm: () => {
      token = armWorktreeCatalogWatchCoverage(commonDir)
    },
    drop: () => {
      if (token !== undefined) {
        dropWorktreeCatalogWatchCoverage(commonDir, token)
        token = undefined
      }
    }
  }
}
