import { posix } from 'node:path'
import { runProcess } from '@orca/process-host'
import type { CredentialGatewayGitScope } from './credential-gateway-launch-tokens'
import { credentialGatewayEnv } from './credential-gateway-env'

/** Forges the credential gateway serves; a remote anywhere else is not in a launch's scope. */
const FORGES = new Set(['github.com', 'gitlab.com'])
// ORCA_CREDENTIAL_GATEWAY_GIT_ALLOW: extra repositories every launch of this coordinator may fetch
// (`forge/owner/repo`, comma separated). Global: readable from every host this coordinator serves.

/** `forge/owner/repo` for an https, scp-like or ssh remote URL on a served forge; null otherwise. */
export function forgeRepoOf(url: string): string | null {
  const match =
    /^https:\/\/(?:[^@/]+@)?([^/:]+)\/(.+?)(?:\.git)?\/?$/.exec(url) ??
    /^ssh:\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+?)(?:\.git)?\/?$/.exec(url) ??
    /^(?:[^@/]+@)?([^/:]+):(?!\/\/)(.+?)(?:\.git)?\/?$/.exec(url)
  if (!match || !FORGES.has(match[1].toLowerCase())) {
    return null
  }
  const path = match[2]
  const parts = path.split('/')
  if (
    parts.length < 2 ||
    parts.some((part) => !/^[A-Za-z0-9_.-]+$/.test(part) || part === '..' || part === '.')
  ) {
    return null
  }
  return `${match[1].toLowerCase()}/${path}`
}

/** The repository's main checkout for a linked worktree, so an agent's own workspace never
 *  stands in for the project. */
async function mainCheckoutOf(checkout: string): Promise<string> {
  const common = await git(checkout, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
  return common.endsWith('/.git') ? common.slice(0, -'/.git'.length) : checkout
}

/** A submodule URL, relative ones (`../x.git`) resolved against the checkout's fetch remote. */
function submoduleRepo(url: string, base: string | null): string | null {
  if (!url.startsWith('./') && !url.startsWith('../')) {
    return forgeRepoOf(url)
  }
  if (!base) {
    return null
  }
  const forge = base.split('/')[0]
  const resolved = posix.normalize(`${base}/${url}`)
  return resolved.startsWith(`${forge}/`) ? forgeRepoOf(`https://${resolved}`) : null
}

async function git(checkout: string, args: string[]): Promise<string> {
  const result = await runProcess({
    program: 'git',
    args: ['-C', checkout, ...args],
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    timeoutMs: 15_000
  }).catch(() => null)
  return result?.code === 0 && !result.timedOut ? result.stdout.trim() : ''
}

function lines(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
}

/**
 * A launch's repositories, from the coordinator's own checkout of the Task's project (never from
 * the host): everything its remotes fetch from, its submodules and the configured extras may be
 * read; only its push remote may be pushed to; its default branches (and `baseBranch`) never.
 * Null when the checkout has no remote on a served forge: no git for that launch.
 */
export async function gitScopeFromCheckout(
  checkout: string,
  options: { baseBranch?: string | null; allow?: string } = {}
): Promise<CredentialGatewayGitScope | null> {
  checkout = await mainCheckoutOf(checkout)
  const remotes = lines(await git(checkout, ['remote']))
  const read = new Set<string>()
  for (const remote of remotes) {
    for (const url of lines(await git(checkout, ['remote', 'get-url', '--all', remote]))) {
      const repo = forgeRepoOf(url)
      if (repo) {
        read.add(repo)
      }
    }
  }
  const fetchRemote = remotes.includes('origin') ? 'origin' : (remotes[0] ?? '')
  const fetchBase = forgeRepoOf(await git(checkout, ['remote', 'get-url', fetchRemote]))
  // Submodules as the forge's default branch has them, not as a working tree may have been edited.
  for (const line of lines(
    await git(checkout, [
      'config',
      '--blob',
      `refs/remotes/${fetchRemote}/HEAD:.gitmodules`,
      '--get-regexp',
      '^submodule\\..*\\.url$'
    ])
  )) {
    const repo = submoduleRepo(line.split(/\s+/)[1] ?? '', fetchBase)
    if (repo) {
      read.add(repo)
    }
  }
  for (const entry of (
    options.allow ??
    credentialGatewayEnv('ORCA_CREDENTIAL_GATEWAY_GIT_ALLOW') ??
    ''
  ).split(',')) {
    const repo = forgeRepoOf(`https://${entry.trim()}`)
    if (repo) {
      read.add(repo)
    }
  }
  const branch = await git(checkout, ['rev-parse', '--abbrev-ref', 'HEAD'])
  // With several remotes and no push setting, origin is often the upstream: no push rather than guess.
  const pushRemote =
    (await git(checkout, ['config', `branch.${branch}.pushRemote`])) ||
    (await git(checkout, ['config', 'remote.pushDefault'])) ||
    (remotes.length === 1 ? remotes[0] : '')
  const push = pushRemote
    ? forgeRepoOf(await git(checkout, ['remote', 'get-url', '--push', pushRemote]))
    : null
  if (read.size === 0 && !push) {
    return null
  }
  const protectedBranches = new Set<string>()
  for (const remote of remotes) {
    const head = await git(checkout, [
      'symbolic-ref',
      '--short',
      '-q',
      `refs/remotes/${remote}/HEAD`
    ])
    if (head.startsWith(`${remote}/`)) {
      protectedBranches.add(head.slice(remote.length + 1))
    }
  }
  if (options.baseBranch) {
    protectedBranches.add(options.baseBranch.replace(/^(?:refs\/heads\/|origin\/)/, ''))
  }
  return {
    read: [...read, ...(push ? [push] : [])].filter(
      (repo, index, all) => all.indexOf(repo) === index
    ),
    push,
    protectedBranches: [...protectedBranches]
  }
}
