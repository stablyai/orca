import type { GiteaPrFile, GiteaPrFiles } from '#shared/source-control/gitea/gitea-pr-types'
import { requestJsonPageAtBase } from './api-request'
import { mapGiteaFileStatus, nonEmptyGiteaPath, trimmedGiteaText } from './pull-request-summary'
import {
  assertGiteaPrHeadMatches,
  readGiteaPages,
  readGiteaPrHeadSha,
  resolveGiteaPrRepo,
  type GiteaLocalGitOptions
} from './pull-request-read'

const FILES_PAGE_SIZE = 50
const FILES_MAX_PAGES = 40
const REQUEST_TIMEOUT_MS = 15_000

type RawGiteaChangedFile = {
  filename?: string | null
  previous_filename?: string | null
  status?: string | null
  additions?: number | null
  deletions?: number | null
  changes?: number | null
  html_url?: string | null
}

export type GiteaPullRequestFilesArgs = {
  repoPath: string
  connectionId?: string | null
  localGitOptions?: GiteaLocalGitOptions
  number: number
  headSha?: string | null
}

export function mapGiteaPrFile(raw: RawGiteaChangedFile): GiteaPrFile | null {
  const path = nonEmptyGiteaPath(raw.filename)
  if (!path) {
    return null
  }
  return {
    path,
    oldPath: nonEmptyGiteaPath(raw.previous_filename),
    status: mapGiteaFileStatus(raw.status),
    additions: raw.additions ?? 0,
    deletions: raw.deletions ?? 0,
    // The files listing never says; the diff's "Binary files" line does, and the diff read corrects it.
    isBinary: false,
    url: trimmedGiteaText(raw.html_url)
  }
}

export async function getGiteaPullRequestFiles(
  args: GiteaPullRequestFilesArgs
): Promise<GiteaPrFiles | null> {
  const resolved = await resolveGiteaPrRepo(args.repoPath, args.connectionId, args.localGitOptions)
  if (!resolved) {
    return null
  }
  const pullsPath = `/repos/${resolved.repoPath}/pulls/${encodeURIComponent(String(args.number))}`
  const requestedHeadSha = trimmedGiteaText(args.headSha)
  const before = await readGiteaPrHeadSha(resolved, pullsPath, REQUEST_TIMEOUT_MS)
  if (!before.found) {
    return null
  }
  if (requestedHeadSha) {
    assertGiteaPrHeadMatches(requestedHeadSha, before.headSha)
  }
  const files = await readGiteaPages(
    (page) =>
      requestJsonPageAtBase<RawGiteaChangedFile>(
        resolved.apiBase,
        `${pullsPath}/files`,
        {
          searchParams: { page, limit: FILES_PAGE_SIZE },
          timeoutMs: REQUEST_TIMEOUT_MS
        },
        true
      ),
    FILES_PAGE_SIZE,
    FILES_MAX_PAGES
  )
  const after = await readGiteaPrHeadSha(resolved, pullsPath, REQUEST_TIMEOUT_MS)
  if (!after.found) {
    return null
  }
  assertGiteaPrHeadMatches(before.headSha, after.headSha)
  return {
    headSha: before.headSha,
    files: files.items.flatMap((raw) => {
      const file = mapGiteaPrFile(raw)
      return file ? [file] : []
    }),
    incomplete: files.incomplete
  }
}
