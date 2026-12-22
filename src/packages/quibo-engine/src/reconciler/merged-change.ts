import { z } from 'zod'
import type { ChangedFile, PullRequestLookup } from '../contracts'
import type { Exec } from '../runner/orca/orca-cli'

const FILES_PER_PAGE = 100
const MAX_FILE_PAGES = 5

const pullSchema = z.object({ merged: z.boolean(), merge_commit_sha: z.string().nullish() })
const filesSchema = z.array(
  z.object({
    filename: z.string(),
    status: z.string(),
    additions: z.number(),
    deletions: z.number(),
    patch: z.string().nullish()
  })
)

/** By file and not as one diff: GitHub refuses a whole diff once it is large. */
export function createMergedChangeReader(
  exec: Exec,
  slugOf: (repo: string) => Promise<string | null>
): Required<Pick<PullRequestLookup, 'mergedChange'>> {
  async function gh(path: string): Promise<unknown> {
    const result = await exec('gh', ['api', path])
    if (result.code !== 0) {
      throw new Error('gh failed')
    }
    return JSON.parse(result.stdout)
  }

  return {
    async mergedChange(repo, number) {
      try {
        const slug = await slugOf(repo)
        if (!slug) {
          return null
        }
        const pull = pullSchema.parse(await gh(`repos/${slug}/pulls/${number}`))
        if (!pull.merged || !pull.merge_commit_sha) {
          return 'not-merged'
        }
        const files: ChangedFile[] = []
        let complete = false
        for (let page = 1; page <= MAX_FILE_PAGES && !complete; page += 1) {
          const read = filesSchema.parse(
            await gh(`repos/${slug}/pulls/${number}/files?per_page=${FILES_PER_PAGE}&page=${page}`)
          )
          files.push(
            ...read.map(({ filename: path, status, additions, deletions, patch }) => ({
              path,
              status,
              additions,
              deletions,
              patch: patch ?? null
            }))
          )
          complete = read.length < FILES_PER_PAGE
        }
        return { commitSha: pull.merge_commit_sha, files, complete }
      } catch {
        return null
      }
    }
  }
}
