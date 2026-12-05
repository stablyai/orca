import { normalizeWatchKey } from '../creation/worktree-base-directory-watch-targets'

const coverage = new Map<string, { token: number; consumerId: () => number | null }>()
let nextToken = 0

export function armWorktreeCatalogWatchCoverage(
  commonDir: string,
  consumerId: () => number | null
): number {
  const token = ++nextToken
  coverage.set(normalizeWatchKey(commonDir), { token, consumerId })
  return token
}

export function dropWorktreeCatalogWatchCoverage(commonDir: string, token: number): void {
  const key = normalizeWatchKey(commonDir)
  if (coverage.get(key)?.token === token) {
    coverage.delete(key)
  }
}

export function readWorktreeCatalogWatchCoverage(commonDir: string): string | null {
  const entry = coverage.get(normalizeWatchKey(commonDir))
  const id = entry?.consumerId()
  return entry && id != null ? `${entry.token}:${id}` : null
}

export function createWorktreeCatalogWatchCoverage(
  commonDir: string,
  consumerId: () => number | null
): {
  arm: () => void
  drop: () => void
} {
  let token: number | undefined
  return {
    arm: () => {
      token = armWorktreeCatalogWatchCoverage(commonDir, consumerId)
    },
    drop: () => {
      if (token !== undefined) {
        dropWorktreeCatalogWatchCoverage(commonDir, token)
        token = undefined
      }
    }
  }
}
