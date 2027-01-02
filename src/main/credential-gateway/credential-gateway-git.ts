import type { IncomingMessage, ServerResponse } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { pipeline } from 'node:stream'
import { refuse } from './credential-gateway-refusal'
import {
  basicAuthorization,
  forgeCredential,
  type ForgeCredential
} from './credential-gateway-git-credentials'
import { pushThroughMirror } from './credential-gateway-git-mirror'
import { isProtectedBranch, type CredentialGatewayLaunch } from './credential-gateway-launch-tokens'
import { boundUpstream, logStreamEnd } from './credential-gateway-request-limits'

/** Forges whose repositories the credential gateway serves; anything else is refused. */
const FORGES = new Set(['github.com', 'gitlab.com'])
const SEGMENT = /^[A-Za-z0-9_.-]{1,100}$/
// A grant id names the launch's namespace in the mirror, so it must be a plain ref component.
const NAMESPACE = /^[A-Za-z0-9_-]{1,80}$/
const BRANCH = /^(?!.*\.\.)(?!.*\/\/)(?!\/)(?!.*\/$)[A-Za-z0-9._/-]{1,200}$/

type GitCall = {
  forge: string
  /** owner/repo (GitLab: group/subgroup/repo), without .git. */
  repo: string
  service: 'git-upload-pack' | 'git-receive-pack'
  /** The discovery GET, or the service POST. */
  phase: 'refs' | 'rpc'
}

/** `/git/<forge>/<owner>/<repo>[.git]/(info/refs?service=…|git-upload-pack|git-receive-pack)`;
 *  null for anything else, LFS included (refused for hosts in v1). */
export function parseGitCall(method: string, url: string): GitCall | null {
  const [path, query = ''] = url.split('?')
  const parts = path.split('/').slice(2)
  const forge = parts.shift() ?? ''
  if (!FORGES.has(forge)) {
    return null
  }
  const tail = parts.slice(-2).join('/')
  const isRefs = tail === 'info/refs'
  const last = parts.at(-1) ?? ''
  const repoParts = parts.slice(0, isRefs ? -2 : -1)
  if (
    repoParts.length < 2 ||
    repoParts.length > 6 ||
    !repoParts.every((p) => SEGMENT.test(p) && p !== '.' && p !== '..')
  ) {
    return null
  }
  const repo = repoParts.join('/').replace(/\.git$/, '')
  if (isRefs && method === 'GET') {
    const service = new URLSearchParams(query).get('service')
    return service === 'git-upload-pack' || service === 'git-receive-pack'
      ? { forge, repo, service, phase: 'refs' }
      : null
  }
  if (method === 'POST' && (last === 'git-upload-pack' || last === 'git-receive-pack')) {
    return { forge, repo, service: last, phase: 'rpc' }
  }
  return null
}

const FORWARDED = ['content-type', 'accept', 'git-protocol', 'content-encoding', 'user-agent']

/** Fetches pass through to the forge on the coordinator's own login. */
function fetchPassthrough(
  call: GitCall,
  req: IncomingMessage,
  res: ServerResponse,
  credential: ForgeCredential,
  log: ((line: string) => void) | undefined
): void {
  const headers: Record<string, string> = { authorization: basicAuthorization(credential) }
  for (const name of FORWARDED) {
    const value = req.headers[name]
    if (typeof value === 'string') {
      headers[name] = value
    }
  }
  const suffix = call.phase === 'refs' ? `info/refs?service=${call.service}` : call.service
  const upstream = httpsRequest(
    { host: call.forge, path: `/${call.repo}.git/${suffix}`, method: req.method, headers },
    (answer) => {
      res.writeHead(answer.statusCode ?? 502, {
        'content-type': answer.headers['content-type'] ?? 'application/octet-stream',
        'cache-control': 'no-cache'
      })
      pipeline(answer, res, logStreamEnd(log, `git fetch ${call.forge}`))
    }
  )
  upstream.on('error', () => refuse(res, 502, 'The credential gateway could not reach the forge.'))
  boundUpstream(upstream, res)
  pipeline(req, upstream, logStreamEnd(log, `git fetch upload ${call.forge}`))
}

/** `forge/owner/repo` as scopes hold it: lower case, no `.git`, so a URL's spelling never matters. */
function scopeKey(path: string): string {
  return path.toLowerCase().replace(/\.git$/, '')
}

function inScope(entries: readonly string[], key: string): boolean {
  return entries.some((entry) => scopeKey(entry) === key)
}

/** `/git/…` for one launch, only on the repositories the coordinator bound to it: fetches pass
 *  through for any of its read repositories; pushes only to its push repository, only its own
 *  non-protected branch, and only through the coordinator's mirror. No scope: no git at all. */
export async function gatewayGit(
  launch: CredentialGatewayLaunch,
  req: IncomingMessage,
  res: ServerResponse,
  mirrorRoot: string,
  grantLive: (grantId: string) => boolean,
  log?: (line: string) => void
): Promise<void> {
  const call = parseGitCall(req.method ?? 'GET', req.url ?? '')
  if (!call) {
    refuse(res, 403, 'The credential gateway does not carry this git call.')
    return
  }
  const scope = launch.git
  if (!scope) {
    refuse(res, 403, 'This worker has no repositories on the coordinator.')
    return
  }
  const key = scopeKey(`${call.forge}/${call.repo}`)
  const pushing = call.service === 'git-receive-pack'
  if (!inScope(pushing ? (scope.push ? [scope.push] : []) : scope.read, key)) {
    refuse(res, 403, `This worker may not ${pushing ? 'push to' : 'fetch'} ${key}.`)
    return
  }
  const branch = launch.branch
  if (
    pushing &&
    (!branch ||
      !BRANCH.test(branch) ||
      isProtectedBranch(scope, branch) ||
      !NAMESPACE.test(launch.grantId ?? ''))
  ) {
    refuse(res, 403, 'This worker has no branch it may push.')
    return
  }
  const credential = await forgeCredential(call.forge)
  if (!credential) {
    refuse(res, 503, `The coordinator has no git login for ${call.forge}.`)
    return
  }
  if (!pushing || !branch || !launch.grantId) {
    fetchPassthrough(call, req, res, credential, log)
    return
  }
  await pushThroughMirror(
    {
      forge: call.forge,
      repo: call.repo,
      phase: call.phase,
      namespace: launch.grantId,
      branch,
      owner: launch.taskId ?? launch.dispatchId ?? launch.grantId,
      dispatchId: launch.dispatchId,
      baseBranches: scope.protectedBranches,
      grantLive
    },
    req,
    res,
    credential,
    mirrorRoot
  )
}
