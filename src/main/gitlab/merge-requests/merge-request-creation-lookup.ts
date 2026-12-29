import {
  getHostedReviewLocalGitOptions,
  type HostedReviewExecutionOptions
} from '../../source-control/hosted-review-git-options'
import { glabExecFileAsync } from '../../git/command-runner/hosted-cli/glab-exec-file'
import {
  glabHostEnvOptions,
  glabHostnameArgs,
  glabRepoExecOptions
} from '../projects/gitlab-project-ref-resolution'
import { encodedProject } from '../projects/project-path-encoding'
import type { ProjectRef } from '../projects/project-ref-parser'

export function parseMergeRequestPayload(stdout: string): { number: number; url: string } | null {
  const trimmed = stdout.trim()
  if (!trimmed) {
    return null
  }
  try {
    const parsed = JSON.parse(trimmed) as {
      iid?: unknown
      number?: unknown
      web_url?: unknown
      webUrl?: unknown
      url?: unknown
    }
    const number = Number(parsed.iid ?? parsed.number)
    const url =
      typeof parsed.web_url === 'string'
        ? parsed.web_url.trim()
        : typeof parsed.webUrl === 'string'
          ? parsed.webUrl.trim()
          : typeof parsed.url === 'string'
            ? parsed.url.trim()
            : ''
    if (Number.isInteger(number) && number > 0 && url) {
      return { number, url }
    }
  } catch {
    // Fall through to URL parsing for glab's normal text output.
  }
  const urlMatch = trimmed.match(/https?:\/\/[^\s]+\/-\/merge_requests\/(\d+)/)
  if (!urlMatch) {
    return null
  }
  return { number: Number(urlMatch[1]), url: urlMatch[0] }
}

export async function findOpenMRByHeadBase(args: {
  repoPath: string
  projectRef: ProjectRef
  head: string
  base: string
  connectionId?: string | null
  options?: HostedReviewExecutionOptions
}): Promise<{ number: number; url: string } | null> {
  // Why: `mr list --output json` needs glab 1.37; Ubuntu 24.04 ships 1.36, which rejects the flag.
  const { stdout } = await glabExecFileAsync(
    [
      'api',
      ...glabHostnameArgs(
        args.projectRef,
        args.repoPath,
        args.connectionId,
        getHostedReviewLocalGitOptions(args.options)
      ),
      `projects/${encodedProject(args.projectRef.path)}/merge_requests?source_branch=${encodeURIComponent(args.head)}&target_branch=${encodeURIComponent(args.base)}&state=opened&per_page=2`
    ],
    {
      ...glabRepoExecOptions(args.repoPath, args.connectionId),
      ...(args.connectionId ? {} : getHostedReviewLocalGitOptions(args.options)),
      ...glabHostEnvOptions(args.projectRef)
    }
  )
  const list: {
    iid?: number
    number?: number
    web_url?: string
    webUrl?: string
    url?: string
    source_project_id?: number
    target_project_id?: number
  }[] = JSON.parse(stdout)
  const matches = list.filter((mr) => mr.source_project_id === mr.target_project_id)
  if (matches.length !== 1) {
    return null
  }
  return parseMergeRequestPayload(JSON.stringify(matches[0]))
}
