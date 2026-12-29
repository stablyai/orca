import type { GitLabMRFile } from '#shared/gitlab/gitlab-types'
import { encodedProject } from '../projects/project-path-encoding'
import { glabHostnameArgs, glabProjectExecOptions } from '../projects/gitlab-project-ref-resolution'
import {
  parseGlabJsonList,
  parseGlabPaginationHeader,
  type GlabApiResponse
} from '../requests/glab-api-response'
import { GitLabIncompletePaginationError } from '../requests/gitlab-paginated-list'
import { glabApiWithHeaders } from '../requests/glab-request-admission'
import type { LocalGitExecOptions } from '../projects/gitlab-known-host-probe'
import type { ProjectRef } from '../projects/project-ref-parser'
import {
  classifyGlabError,
  isGlabInternalServerError,
  isRejectedPerPage
} from '../requests/glab-error-classification'
import { extractExecError } from '../../git/command-runner/process-capture/exec-error'

/** Count unified hunks only; header-less agent diffs need the separate shared/native-chat-diff parser. */
function countDiffLines(diff: string): { additions: number; deletions: number } {
  let additions = 0
  let deletions = 0
  // Inside a hunk ---/+++ are content prefixes, not file headers.
  let inHunk = false
  let cursor = 0
  while (cursor < diff.length) {
    if (diff.startsWith('@@', cursor)) {
      inHunk = true
    } else if (inHunk) {
      const prefix = diff.charCodeAt(cursor)
      if (prefix === 43) {
        additions += 1
      } else if (prefix === 45) {
        deletions += 1
      }
    }
    const newline = diff.indexOf('\n', cursor)
    if (newline === -1) {
      break
    }
    cursor = newline + 1
  }
  return { additions, deletions }
}

type RawMRFile = {
  new_path?: string
  old_path?: string
  diff?: string
  new_file?: boolean
  deleted_file?: boolean
  renamed_file?: boolean
  binary?: boolean
  too_large?: boolean
}

function mapMRFile(raw: RawMRFile): GitLabMRFile {
  const diff = raw.diff ?? ''
  const counts = countDiffLines(diff)
  const status = raw.new_file
    ? 'added'
    : raw.deleted_file
      ? 'removed'
      : raw.renamed_file
        ? 'renamed'
        : 'modified'
  return {
    path: raw.new_path ?? raw.old_path ?? '',
    ...(raw.old_path && raw.old_path !== raw.new_path ? { oldPath: raw.old_path } : {}),
    status,
    additions: counts.additions,
    deletions: counts.deletions,
    isBinary: Boolean(raw.binary || raw.too_large || !diff),
    ...(diff ? { diff } : {})
  }
}

const MR_FILES_LIMIT = 1_000
// Allow 50 pages of 20 files plus one probe when the host omits totals.
const MR_FILES_MAX_PAGES = 51
const MR_FILES_PAGE_SIZE = 100
// Stock GitLab clamps oversized per_page; some customized deployments reject values above its default 20.
const MR_FILES_FALLBACK_PAGE_SIZE = 20
// GitLab before 15.7 lacks the diffs route; skip its 404 once the changes route has worked.
const changesRouteHosts = new Set<string>()
// Hosts whose diffs route rejected per_page=100; keep reading smaller pages up to the same limit.
const cappedPerPageHosts = new Set<string>()

function fileLimitError(): GitLabIncompletePaginationError {
  return new GitLabIncompletePaginationError(
    `GitLab MR exceeds the limit of ${MR_FILES_LIMIT} files`
  )
}

export async function fetchMRFiles(
  repoPath: string,
  projectRef: ProjectRef,
  iid: number,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<GitLabMRFile[]> {
  const read = (endpoint: string): Promise<GlabApiResponse> =>
    glabApiWithHeaders(
      [
        ...glabHostnameArgs(projectRef, repoPath, connectionId, localGitOptions),
        `projects/${encodedProject(projectRef.path)}/merge_requests/${iid}/${endpoint}`
      ],
      glabProjectExecOptions(repoPath, projectRef, connectionId, localGitOptions)
    )
  let files: RawMRFile[] = []
  const readDiffs = async (pageSize: number): Promise<void> => {
    let knownTotal: number | undefined
    let knownTotalPages: number | undefined
    let page = 1
    while (page <= MR_FILES_MAX_PAGES) {
      let rows: RawMRFile[]
      let headers: GlabApiResponse['headers']
      try {
        const response = await read(`diffs?per_page=${pageSize}&page=${page}`)
        rows = parseGlabJsonList<RawMRFile>(response.body)
        headers = response.headers
      } catch (error) {
        if (page === 1) {
          throw error
        }
        throw new GitLabIncompletePaginationError(
          `GitLab MR files incomplete: failed to read diff page ${page}`,
          { cause: error }
        )
      }
      if (files.length + rows.length > MR_FILES_LIMIT) {
        throw fileLimitError()
      }
      files.push(...rows)
      const rawNextPage = headers['x-next-page']
      const nextPage = parseGlabPaginationHeader(rawNextPage, 1)
      if (rawNextPage && nextPage !== page + 1) {
        throw new GitLabIncompletePaginationError(
          'GitLab MR files incomplete due to invalid X-Next-Page'
        )
      }
      knownTotalPages = parseGlabPaginationHeader(headers['x-total-pages'], 1) ?? knownTotalPages
      knownTotal = parseGlabPaginationHeader(headers['x-total'], 0) ?? knownTotal
      const hasKnownBound = knownTotalPages !== undefined || knownTotal !== undefined
      const reachedKnownPages = knownTotalPages === undefined || page >= knownTotalPages
      const reachedKnownTotal = knownTotal === undefined || files.length >= knownTotal
      if (nextPage === undefined && hasKnownBound && reachedKnownPages && reachedKnownTotal) {
        return
      }
      if (nextPage !== undefined || hasKnownBound) {
        if (!rows.length) {
          throw new GitLabIncompletePaginationError(
            'GitLab MR files incomplete due to inconsistent pagination'
          )
        }
        if (files.length === MR_FILES_LIMIT) {
          throw fileLimitError()
        }
        page += 1
        continue
      }
      if (rawNextPage === '') {
        return
      }
      const perPage = parseGlabPaginationHeader(headers['x-per-page'], 1)
      if (rows.length < (perPage ?? pageSize)) {
        return
      }
      page += 1
    }
    throw new GitLabIncompletePaginationError('GitLab MR files incomplete at the diff page limit')
  }
  const readChanges = async (): Promise<RawMRFile[]> => {
    // The legacy payload is the MR with its file entries under changes; it is not paginated.
    const { body } = await read('changes')
    const data: { changes?: RawMRFile[]; overflow?: boolean } = JSON.parse(body)
    if (data.overflow || !Array.isArray(data.changes)) {
      throw new Error('GitLab MR changes incomplete')
    }
    if (data.changes.length > MR_FILES_LIMIT) {
      throw fileLimitError()
    }
    return data.changes
  }
  if (changesRouteHosts.has(projectRef.host)) {
    files = await readChanges()
  } else if (cappedPerPageHosts.has(projectRef.host)) {
    await readDiffs(MR_FILES_FALLBACK_PAGE_SIZE)
  } else {
    try {
      await readDiffs(MR_FILES_PAGE_SIZE)
    } catch (error) {
      // Only a first-page error can signal a host capability.
      if (files.length > 0) {
        throw error
      }
      // Status decisions read stderr only: a timeout or maxBuffer kill leaves diff text on stdout.
      const detail = extractExecError(error)
      if (classifyGlabError(detail.stderr).type === 'not_found') {
        files = await readChanges()
        changesRouteHosts.add(projectRef.host)
      } else if (isRejectedPerPage(detail.stderr, detail.stdout)) {
        await readDiffs(MR_FILES_FALLBACK_PAGE_SIZE)
        cappedPerPageHosts.add(projectRef.host)
      } else if (isGlabInternalServerError(detail.stderr)) {
        // A 500 can be one heavy MR rather than the host's page limit, so it never caps the host.
        await readDiffs(MR_FILES_FALLBACK_PAGE_SIZE)
      } else {
        throw error
      }
    }
  }
  return files.map(mapMRFile).filter((file) => file.path)
}
