import type { OptionalProjectItemField } from './project-view-cache'
import type { GitHubProjectOwnerType } from '#shared/github/projects/project-types'
import type { GitHubProjectViewError } from '#shared/github/projects/project-result-types'
import { acquire, release } from '../execution/github-operation-slots'
import { extractExecError } from '../../git/command-runner/process-capture/exec-error'
import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'
import { noteRepositoryRateLimitSpend, repositoryRateLimitGuard } from '../api/rate-limit'
import { projectGhExecOptions, projectHostAuthenticationError } from './project-host-execution'
import {
  classifyProjectError,
  driftError,
  rateLimitedError,
  type GhGraphqlError
} from './project-error-classification'
import { ownerQueryRoot } from './project-view-config'
import type { RawItem } from './project-view-item-normalization'
import {
  FIELD_CONFIG_FRAGMENT,
  fieldValuesSelection,
  itemContentSelection
} from './project-view-query-fragments'

type RawItemsPage = {
  totalCount?: number
  pageInfo?: { hasNextPage?: boolean; endCursor?: string | null }
  nodes?: (RawItem | null)[]
}

type ItemsPageArgs = {
  owner: string
  ownerType: GitHubProjectOwnerType
  projectNumber: number
  query: string
  first: number
  after: string | null
  unsupportedFields: ReadonlySet<OptionalProjectItemField>
  host?: string
}

type ItemsPageResult =
  | { ok: true; page: RawItemsPage }
  | {
      ok: false
      error: GitHubProjectViewError
      rawErrors: GhGraphqlError[]
      stderr: string
    }

// Preserve raw GraphQL errors for parent-field capability retry decisions.
export async function fetchItemsPageWithRaw(args: ItemsPageArgs): Promise<ItemsPageResult> {
  const authError = await projectHostAuthenticationError(args.host)
  if (authError) {
    return { ok: false, error: authError, rawErrors: [], stderr: '' }
  }
  const root = ownerQueryRoot(args.ownerType)
  const ghArgs = itemsPageGhArgs(args, root)

  // Enterprise traffic has separate quota from the shared github.com snapshot.
  const guard = repositoryRateLimitGuard(args, 'graphql')
  if (guard.blocked) {
    return {
      ok: false,
      error: rateLimitedError(guard),
      rawErrors: [],
      stderr: ''
    }
  }
  await acquire()
  noteRepositoryRateLimitSpend(args, 'graphql')
  try {
    let stdout = ''
    let stderr = ''
    let execFailed = false
    try {
      const r = await ghExecFileAsync(ghArgs, {
        encoding: 'utf-8',
        ...projectGhExecOptions(args.host)
      })
      stdout = r.stdout
      stderr = r.stderr
    } catch (err) {
      const extracted = extractExecError(err)
      stderr = extracted.stderr
      stdout = extracted.stdout
      execFailed = true
    }
    return parseItemsPage({ stdout, stderr, execFailed }, root, args.host)
  } finally {
    release()
  }
}

function itemsPageGhArgs(args: ItemsPageArgs, root: string): string[] {
  const afterArg = args.after ? `, after: $after` : ''
  const afterVar = args.after ? `$after:String!, ` : ''
  const query = `
    query(${afterVar}$owner:String!, $num:Int!, $q:String!, $first:Int!) {
      ${root}(login:$owner) {
        projectV2(number:$num) {
          items(first:$first${afterArg}, query:$q, orderBy:{ field: POSITION, direction: ASC }) {
            totalCount
            pageInfo { hasNextPage endCursor }
            nodes {
              id
              type
              updatedAt
              content {
                ${itemContentSelection(!args.unsupportedFields.has('parent'), !args.unsupportedFields.has('subIssuesSummary'))}
              }
              ${fieldValuesSelection(!args.unsupportedFields.has('linkedPullRequests'), !args.unsupportedFields.has('issueFields'))}
            }
          }
        }
      }
    }
    ${FIELD_CONFIG_FRAGMENT}
  `
  const ghArgs: string[] = ['api', 'graphql', '-f', `query=${query}`]
  ghArgs.push('-f', `owner=${args.owner}`)
  ghArgs.push('-F', `num=${args.projectNumber}`)
  ghArgs.push('-f', `q=${args.query}`)
  ghArgs.push('-F', `first=${args.first}`)
  if (args.after) {
    ghArgs.push('-f', `after=${args.after}`)
  }
  return ghArgs
}

function parseItemsPage(
  { stdout, stderr, execFailed }: { stdout: string; stderr: string; execFailed: boolean },
  root: string,
  host: string | undefined
): ItemsPageResult {
  let parsed: { data?: Record<string, unknown>; errors?: GhGraphqlError[] } = {}
  try {
    parsed = JSON.parse(stdout)
  } catch {
    // Unparseable failed stdout must retain stderr's error rather than become missing data.
    if (execFailed) {
      return {
        ok: false,
        error: classifyProjectError(stderr, stdout, host),
        rawErrors: [],
        stderr
      }
    }
    return {
      ok: false,
      error: driftError('failed to parse items response'),
      rawErrors: [],
      stderr
    }
  }
  // Prefer parsed GraphQL errors, otherwise classify failed execution from stderr.
  if (execFailed && (!parsed.errors || parsed.errors.length === 0) && !parsed.data) {
    return {
      ok: false,
      error: classifyProjectError(stderr, stdout, host),
      rawErrors: [],
      stderr
    }
  }
  if (parsed.errors && parsed.errors.length > 0) {
    return {
      ok: false,
      error: classifyProjectError(stderr, stdout, host),
      rawErrors: parsed.errors,
      stderr
    }
  }
  const top = parsed.data?.[root] as { projectV2?: { items?: RawItemsPage } | null } | undefined
  const page = top?.projectV2?.items
  if (!page) {
    return {
      ok: false,
      error: {
        type: 'not_found',
        message: 'Project or view not found.',
        reason: 'project_or_view_not_found'
      },
      rawErrors: [],
      stderr
    }
  }
  return { ok: true, page }
}
