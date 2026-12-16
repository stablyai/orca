import { lstat, readFile, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import type { HostedReviewProvider } from '../../shared/source-control/hosted-review/hosted-review-contracts'
import {
  openLocalRegularFile,
  readLocalFileBounded
} from '../filesystem/local-file-io/local-regular-file-read'

const BITBUCKET_TEMPLATE_MAX_BYTES = 64 * 1024

const PULL_REQUEST_TEMPLATE_CANDIDATES = [
  '.github/pull_request_template.md',
  '.github/PULL_REQUEST_TEMPLATE.md',
  '.azuredevops/pull_request_template.md',
  '.azuredevops/PULL_REQUEST_TEMPLATE.md',
  '.gitea/pull_request_template.md',
  '.gitea/PULL_REQUEST_TEMPLATE.md',
  'pull_request_template.md',
  'PULL_REQUEST_TEMPLATE.md',
  'docs/pull_request_template.md',
  'docs/PULL_REQUEST_TEMPLATE.md'
]

const MERGE_REQUEST_TEMPLATE_CANDIDATES = [
  '.gitlab/merge_request_templates/Default.md',
  '.gitlab/merge_request_templates/default.md',
  '.gitlab/merge_request_template.md',
  '.gitlab/MERGE_REQUEST_TEMPLATE.md'
]

function getTemplateCandidates(provider?: HostedReviewProvider | null): string[] {
  if (provider === 'bitbucket') {
    return ['.bitbucket/pull_request_template.md', ...PULL_REQUEST_TEMPLATE_CANDIDATES]
  }
  if (provider === 'gitlab') {
    return [...MERGE_REQUEST_TEMPLATE_CANDIDATES, ...PULL_REQUEST_TEMPLATE_CANDIDATES]
  }
  return PULL_REQUEST_TEMPLATE_CANDIDATES
}

/** A committed link can aim at an ignored secret inside the checkout (.env, .git/config); hosts do not follow them either. */
async function hasSymlinkComponent(repoPath: string, relativeCandidate: string): Promise<boolean> {
  let current = repoPath
  for (const segment of relativeCandidate.split('/')) {
    current = join(current, segment)
    if ((await lstat(current)).isSymbolicLink()) {
      return true
    }
  }
  return false
}

async function readBitbucketTemplate(filePath: string): Promise<string | null> {
  const { handle, stats } = await openLocalRegularFile(filePath)
  try {
    if (stats.size > BITBUCKET_TEMPLATE_MAX_BYTES) {
      return null
    }
    const content = await readLocalFileBounded(handle, BITBUCKET_TEMPLATE_MAX_BYTES, stats.size)
    return content.toString('utf8')
  } finally {
    await handle.close()
  }
}

export async function readHostedPullRequestTemplate(
  repoPath: string,
  connectionId?: string | null
): Promise<string> {
  return readHostedReviewTemplate(repoPath, connectionId)
}

export async function readHostedReviewTemplate(
  repoPath: string,
  connectionId?: string | null,
  provider?: HostedReviewProvider | null
): Promise<string> {
  if (connectionId) {
    return ''
  }
  let canonicalRepo: string
  try {
    canonicalRepo = await realpath(repoPath)
  } catch {
    return ''
  }
  for (const relativeCandidate of getTemplateCandidates(provider)) {
    try {
      if (await hasSymlinkComponent(repoPath, relativeCandidate)) {
        continue
      }
      const canonicalCandidate = await realpath(join(repoPath, relativeCandidate))
      const rel = relative(canonicalRepo, canonicalCandidate)
      if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
        continue
      }
      if (provider === 'bitbucket') {
        const content = await readBitbucketTemplate(canonicalCandidate)
        if (content !== null) {
          return content
        }
      } else {
        return await readFile(canonicalCandidate, 'utf8')
      }
    } catch {
      // Try the next conventional hosted-review template path.
    }
  }
  return ''
}

export async function resolveHostedReviewBodyForGeneration(args: {
  body: string
  repoPath: string
  connectionId?: string | null
  provider?: HostedReviewProvider | null
  useTemplate?: boolean
  wslDistro?: string
}): Promise<string> {
  if (!args.useTemplate || args.body.trim() || (args.provider === 'bitbucket' && args.wslDistro)) {
    return args.body
  }
  // Generated bodies bypass provider template fallback; include the requested template in AI context first.
  return readHostedReviewTemplate(args.repoPath, args.connectionId, args.provider)
}

export async function readHostedReviewTemplatePrefill(args: {
  repoPath: string
  connectionId?: string | null
  provider: HostedReviewProvider
  useTemplate?: boolean
  body?: string
  wslDistro?: string
}): Promise<{ body?: string }> {
  if (!args.useTemplate || args.body?.trim() || args.wslDistro) {
    return {}
  }
  const body = await readHostedReviewTemplate(args.repoPath, args.connectionId, args.provider)
  return body ? { body } : {}
}
