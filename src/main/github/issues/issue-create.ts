import type {
  GitHubCreateIssueFields,
  GitHubCreateIssueResult
} from '#shared/work-items/issue-mutation-types'
import type { IssueSourcePreference } from '#shared/repository/repo-types'
import type { LocalGitExecOptions } from '../repositories/github-repository-identity'
import {
  resolveGitHubRepoExecution,
  resolveIssueGitHubApiRepositorySource
} from '../repositories/github-api-repository'
import { acquire, release } from '../execution/github-operation-slots'
import { extractExecError } from '../../git/command-runner/process-capture/exec-error'
import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'
import { codeHostFailure } from '#shared/source-control/code-host-failure-copy'

function githubIssueErrorMessage(error: unknown): string {
  const { stderr, stdout } = extractExecError(error)
  return [stderr.trim(), stdout.trim()].filter(Boolean).join('\n')
}

type CreatedIssueReply = {
  number?: number
  html_url?: string
  url?: string
  labels?: unknown
  assignees?: unknown
}

/** A reply list that can't be read proves nothing was dropped, so it reports none. */
function namesMissingFrom(
  reply: unknown,
  requested: string[] | undefined,
  nameKey: 'name' | 'login'
): string[] {
  if (!requested?.length || !Array.isArray(reply)) {
    return []
  }
  const applied = new Set<string>()
  for (const entry of reply) {
    const name = typeof entry === 'string' ? entry : entry?.[nameKey]
    if (typeof name !== 'string') {
      return []
    }
    applied.add(name.toLowerCase())
  }
  return requested.filter((name) => !applied.has(name.toLowerCase()))
}

/** GitHub creates the issue but silently drops labels and assignees the user may not set. */
function fieldsNotApplied(
  reply: CreatedIssueReply,
  fields: GitHubCreateIssueFields | undefined
): { notApplied?: GitHubCreateIssueFields } {
  const labels = namesMissingFrom(reply.labels, fields?.labels, 'name')
  const assignees = namesMissingFrom(reply.assignees, fields?.assignees, 'login')
  if (labels.length === 0 && assignees.length === 0) {
    return {}
  }
  return {
    notApplied: {
      ...(labels.length > 0 ? { labels } : {}),
      ...(assignees.length > 0 ? { assignees } : {})
    }
  }
}

/** Explicit owner/repo preserves the Tasks-selected source independently of cwd remotes. */
export async function createIssue(
  repoPath: string,
  title: string,
  body: string,
  preference?: IssueSourcePreference,
  connectionId?: string | null,
  fields?: GitHubCreateIssueFields,
  localGitOptions: LocalGitExecOptions = {}
): Promise<GitHubCreateIssueResult> {
  const trimmedTitle = title.trim()
  if (!trimmedTitle) {
    return codeHostFailure('titleRequired')
  }
  const { ownerRepo, ghOptions } = await resolveGitHubRepoExecution(
    repoPath,
    async () =>
      (
        await resolveIssueGitHubApiRepositorySource(
          repoPath,
          preference,
          connectionId,
          localGitOptions
        )
      ).source,
    connectionId,
    localGitOptions
  )
  if (!ownerRepo) {
    return codeHostFailure('github.repoUnresolved')
  }
  await acquire()
  try {
    const issuesEndpoint = `repos/${ownerRepo.owner}/${ownerRepo.repo}/issues`
    // Why: stdin keeps large inline-image bodies off argv, which Windows caps at 32K chars.
    const createIssueRequest = (issueBody: string) =>
      ghExecFileAsync(['api', '-X', 'POST', issuesEndpoint, '--input', '-'], {
        ...ghOptions,
        stdin: JSON.stringify({
          title: trimmedTitle,
          body: issueBody,
          ...(fields?.labels?.length ? { labels: fields.labels } : {}),
          ...(fields?.assignees?.length ? { assignees: fields.assignees } : {})
        })
      })

    const parseIssue = (stdout: string): CreatedIssueReply => JSON.parse(stdout)

    let data: CreatedIssueReply
    try {
      const { stdout } = await createIssueRequest(body)
      data = parseIssue(stdout)
    } catch (err) {
      const message = githubIssueErrorMessage(err)
      if (!/body is too long \(maximum is \d+ characters\)/i.test(message)) {
        return { ok: false, error: message }
      }

      // GitHub can accept a body on update that it rejects during creation; establish the issue first.
      const { stdout } = await createIssueRequest('')
      data = parseIssue(stdout)
      if (typeof data.number !== 'number') {
        return codeHostFailure('github.unexpectedResponse')
      }

      try {
        await ghExecFileAsync(
          ['api', '-X', 'PATCH', `${issuesEndpoint}/${data.number}`, '--input', '-'],
          { ...ghOptions, stdin: JSON.stringify({ body }) }
        )
      } catch (patchErr) {
        const patchMessage = githubIssueErrorMessage(patchErr)
        const identity = data.html_url ?? data.url ?? `#${data.number}`
        return {
          ok: true,
          number: data.number,
          url: String(data.html_url ?? data.url ?? ''),
          bodySaveWarning: `Issue ${identity} was created, but saving its body failed: ${patchMessage}`,
          ...fieldsNotApplied(data, fields)
        }
      }
    }

    if (typeof data.number !== 'number') {
      return codeHostFailure('github.unexpectedResponse')
    }
    return {
      ok: true,
      number: data.number,
      url: String(data.html_url ?? data.url ?? ''),
      ...fieldsNotApplied(data, fields)
    }
  } catch (err) {
    return { ok: false, error: githubIssueErrorMessage(err) }
  } finally {
    release()
  }
}
