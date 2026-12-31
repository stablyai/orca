import type { GitLabMRFile } from '#shared/gitlab/gitlab-types'
import { encodedProject } from '../projects/project-path-encoding'
import { glabHostnameArgs, glabProjectExecOptions } from '../projects/gitlab-project-ref-resolution'
import {
  parseGlabJsonList,
  parseGlabPaginationHeader,
  type GlabApiResponse
} from '../requests/glab-api-response'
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

// Same cap as GitHub pull request files.
const MAX_MR_FILES = 300
const MR_FILES_PAGE_SIZE = 100
// Counted from the first page: phones and web clients drop the whole details reply after 30 s.
const MR_EXTRA_FILES_BUDGET_MS = 10_000
// Stock GitLab clamps oversized per_page; some customized deployments reject values above its default 20.
const MR_FILES_FALLBACK_PAGE_SIZE = 20
// Phones reject a details reply over 8 MiB, so files past the first 100 lose their diff text beyond this total.
const MAX_MR_DIFF_CHARACTERS = 2_000_000
const MR_FILES_MAX_PAGES = MAX_MR_FILES / MR_FILES_FALLBACK_PAGE_SIZE
// GitLab before 15.7 lacks the diffs route; skip its 404 once the changes route has worked.
const changesRouteHosts = new Set<string>()
// Hosts whose diffs route rejected per_page=100; keep reading smaller pages up to the same limit.
const cappedPerPageHosts = new Set<string>()

export async function fetchMRFiles(
  repoPath: string,
  projectRef: ProjectRef,
  iid: number,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<{ files: GitLabMRFile[]; filesIncomplete?: boolean }> {
  let incomplete = false
  const read = (endpoint: string, signal?: AbortSignal): Promise<GlabApiResponse> =>
    glabApiWithHeaders(
      [
        ...glabHostnameArgs(projectRef, repoPath, connectionId, localGitOptions),
        `projects/${encodedProject(projectRef.path)}/merge_requests/${iid}/${endpoint}`
      ],
      { ...glabProjectExecOptions(repoPath, projectRef, connectionId, localGitOptions), signal }
    )
  const readDiffs = async (pageSize: number): Promise<RawMRFile[]> => {
    const files: RawMRFile[] = []
    let total = 0
    let totalPages = 0
    const extraFilesSignal = AbortSignal.timeout(MR_EXTRA_FILES_BUDGET_MS)
    for (let page = 1; page <= MR_FILES_MAX_PAGES && files.length < MAX_MR_FILES; page += 1) {
      // A host that clamps per_page=100 names more pages before 100 files are read.
      const extraPage =
        page > 1 && (pageSize === MR_FILES_PAGE_SIZE || files.length >= MR_FILES_PAGE_SIZE)
      let rows: RawMRFile[]
      let nextPage: string | undefined
      try {
        const { body, headers } = await read(
          `diffs?per_page=${pageSize}&page=${page}`,
          extraPage ? extraFilesSignal : undefined
        )
        rows = parseGlabJsonList<RawMRFile>(body)
        nextPage = headers['x-next-page']
        total = parseGlabPaginationHeader(headers['x-total'], 0) ?? total
        totalPages = parseGlabPaginationHeader(headers['x-total-pages'], 1) ?? totalPages
        incomplete = nextPage === String(page + 1) || totalPages > page
      } catch (error) {
        if (page === 1) {
          throw error
        }
        // Files already read stay useful when a later page fails.
        incomplete = true
        break
      }
      files.push(...rows)
      // GitLab ends with an empty header; a host that clamps per_page still names the next page.
      const hasNextPage = nextPage === String(page + 1) || rows.length === pageSize
      if (rows.length === 0 || nextPage === '' || !hasNextPage) {
        break
      }
    }
    incomplete ||= files.length < total
    return files
  }
  const readChanges = async (): Promise<RawMRFile[]> => {
    // The legacy payload is the MR with its file entries under changes; it is not paginated.
    const data: { changes?: RawMRFile[]; overflow?: boolean } = JSON.parse(
      (await read('changes')).body
    )
    incomplete = data.overflow === true
    return data.changes ?? []
  }
  let files: RawMRFile[]
  if (changesRouteHosts.has(projectRef.host)) {
    files = await readChanges()
  } else if (cappedPerPageHosts.has(projectRef.host)) {
    files = await readDiffs(MR_FILES_FALLBACK_PAGE_SIZE)
  } else {
    try {
      files = await readDiffs(MR_FILES_PAGE_SIZE)
    } catch (error) {
      // Status decisions read stderr only: a timeout or maxBuffer kill leaves diff text on stdout.
      const detail = extractExecError(error)
      if (classifyGlabError(detail.stderr).type === 'not_found') {
        files = await readChanges()
        changesRouteHosts.add(projectRef.host)
      } else if (isRejectedPerPage(detail.stderr, detail.stdout)) {
        files = await readDiffs(MR_FILES_FALLBACK_PAGE_SIZE)
        cappedPerPageHosts.add(projectRef.host)
      } else if (isGlabInternalServerError(detail.stderr)) {
        // A 500 can be one heavy MR rather than the host's page limit, so it never caps the host.
        files = await readDiffs(MR_FILES_FALLBACK_PAGE_SIZE)
      } else {
        throw error
      }
    }
  }
  let diffCharacters = 0
  const visible = files
    .slice(0, MAX_MR_FILES)
    .map(mapMRFile)
    .filter((file) => file.path)
    .map(({ diff, ...file }, index) => {
      diffCharacters += diff?.length ?? 0
      const keepDiff = index < MR_FILES_PAGE_SIZE || diffCharacters <= MAX_MR_DIFF_CHARACTERS
      return diff && keepDiff ? { ...file, diff } : file
    })
  return {
    files: visible,
    ...(incomplete || visible.length < files.length ? { filesIncomplete: true } : {})
  }
}
