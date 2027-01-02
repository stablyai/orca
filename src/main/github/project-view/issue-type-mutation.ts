import { validateSlugItemArgs } from './project-argument-validation'
import { projectGhExecOptions } from './project-host-execution'
import { runGraphql, type GraphqlVars } from './project-graphql'
import type { GitHubProjectMutationResult } from '#shared/github/projects/project-result-types'
import type { UpdateIssueTypeBySlugArgs } from '#shared/github/projects/project-request-types'

export async function updateIssueTypeBySlug(
  args: UpdateIssueTypeBySlugArgs
): Promise<GitHubProjectMutationResult> {
  const valid = validateSlugItemArgs(args.owner, args.repo, args.number, 'number')
  if (!valid.ok) {
    return valid
  }
  const lookup = await runGraphql<{
    repository?: { issue?: { id?: string } | null } | null
  }>(
    `query($owner:String!, $repo:String!, $num:Int!) {
       repository(owner:$owner, name:$repo) { issue(number:$num) { id } }
     }`,
    { owner: args.owner, repo: args.repo, num: args.number },
    projectGhExecOptions(args.host)
  )
  if (!lookup.ok) {
    return { ok: false, error: lookup.error }
  }
  const issueId = lookup.data.repository?.issue?.id
  if (!issueId) {
    return {
      ok: false,
      error: { type: 'not_found', message: 'Issue not found.', reason: 'issue_not_found' }
    }
  }
  const query = args.issueTypeId
    ? `mutation($issueId:ID!, $issueTypeId:ID!) {
         updateIssueIssueType(input: { issueId: $issueId, issueTypeId: $issueTypeId }) {
           issue { id }
         }
       }`
    : `mutation($issueId:ID!) {
         updateIssueIssueType(input: { issueId: $issueId, issueTypeId: null }) {
           issue { id }
         }
       }`
  const vars: GraphqlVars = args.issueTypeId
    ? { issueId, issueTypeId: args.issueTypeId }
    : { issueId }
  const result = await runGraphql<unknown>(query, vars, projectGhExecOptions(args.host))
  return result.ok ? { ok: true } : { ok: false, error: result.error }
}
