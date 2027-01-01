import type { PreloadApi } from '../../../../../preload/api-types'
import {
  applyGitHubCachePatch,
  gitHubCacheConflicts,
  type GitHubCache,
  type GitHubCacheReceipt,
  type GitHubCacheConflicts
} from '#shared/github/cache/github-cache-patch'
import { GITHUB_CACHE_STORAGE_KEY, readJson, writeJson } from '../web-storage'

export function createWebGithubCacheApi(): Partial<PreloadApi> {
  const read = (): GitHubCache => {
    const { pr, issue } = readJson<GitHubCache>(GITHUB_CACHE_STORAGE_KEY, { pr: {}, issue: {} })
    return { pr: pr ?? {}, issue: issue ?? {} }
  }
  let last: GitHubCacheReceipt | undefined
  return {
    cache: {
      getGitHub: async () => ({ ...read(), supportsPatches: true }),
      setGitHub: async (args) => {
        const save = (): GitHubCacheConflicts | undefined => {
          if ('cache' in args) {
            writeJson(GITHUB_CACHE_STORAGE_KEY, args.cache)
            return
          }
          const { patch, writeId } = args
          if (writeId && last?.writeId === writeId) {
            return last.conflicts
          }
          const current = read()
          const merged = applyGitHubCachePatch(current, patch)
          if (merged !== current) {
            writeJson(GITHUB_CACHE_STORAGE_KEY, merged)
          }
          const conflicts = gitHubCacheConflicts(merged, patch)
          if (writeId) {
            last = { writeId, conflicts }
          }
          return conflicts
        }
        return navigator.locks ? navigator.locks.request(GITHUB_CACHE_STORAGE_KEY, save) : save()
      }
    }
  }
}
