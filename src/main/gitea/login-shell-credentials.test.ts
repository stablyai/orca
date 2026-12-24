import { execFileSync } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../network/http-client'
import { resolveLoginShellEnvironment } from '../startup/shell-environment/login-shell-environment'
import { requestJsonAtBase } from './api-request'
import { _resetPreflightCache, runPreflightCheck } from '../preflight/agent-detection'
import {
  getGiteaAuthConfig,
  getGiteaAuthSnapshot,
  giteaApiBaseUrlForRepo,
  setGiteaApiBaseUrlResolver
} from './auth-config'
import { parseGiteaRepoRef } from './repository-ref'
import { getHostedReviewForBranch } from '../source-control/hosted-review'
import { getHostedReviewCreationEligibility } from '../source-control/hosted-review-creation'

const orcaToken = ['orca', 'fixture'].join('-')
const shellToken = ['shell', 'fixture'].join('-')
let dir: string

/** Stands in for `zsh -ilc`: the profile prints noise and exports, then the probe command runs. */
function stubLoginShell(profile: string): void {
  const shell = join(dir, 'login-shell')
  writeFileSync(shell, `#!/bin/sh\necho 'profile noise'\n${profile}\nexec /bin/sh -c "$2"\n`)
  chmodSync(shell, 0o755)
  vi.stubEnv('SHELL', shell)
}

/** Holds only the environment capture (`env -0`), not the PATH probe of the same shell, until the returned call. */
function stubHeldLoginShell(profile: string): () => void {
  const mayFinish = join(dir, 'profile-may-finish')
  stubLoginShell(
    `case "$2" in *'env -0'*) until [ -e '${mayFinish}' ]; do sleep 0.05; done;; esac\n${profile}`
  )
  return () => writeFileSync(mayFinish, '')
}

function stubClis(exitCodes: Record<string, number>): void {
  for (const [cli, exitCode] of Object.entries(exitCodes)) {
    writeFileSync(join(dir, cli), `#!/bin/sh\nexit ${exitCode}\n`, { mode: 0o755 })
  }
  vi.stubEnv('PATH', `${dir}:${process.env.PATH}`)
}

function repoWithRemote(name: string, remoteUrl: string): string {
  const repoPath = join(dir, name)
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' })
  git('init', '-b', 'feature', repoPath)
  git('-C', repoPath, 'remote', 'add', 'origin', remoteUrl)
  const identity = ['-c', 'user.name=t', '-c', 'user.email=t@example.com']
  git('-C', repoPath, ...identity, 'commit', '--allow-empty', '--no-verify', '-m', 'first')
  git('-C', repoPath, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
  return repoPath
}

describe.skipIf(process.platform === 'win32')('Gitea credentials from the login shell', () => {
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orca-gitea-shell-'))
    vi.stubEnv('ORCA_GITEA_TOKEN', '')
    vi.stubEnv('ORCA_GITEA_API_BASE_URL', '')
  })

  afterEach(() => {
    setGiteaApiBaseUrlResolver(null)
    setMainHttpClient(null)
    _resetPreflightCache()
    vi.unstubAllEnvs()
    rmSync(dir, { recursive: true, force: true })
  })

  it("reads the token and the server URL from one environment, Orca's own first", async () => {
    const finishProfile = stubHeldLoginShell(
      `export ORCA_GITEA_TOKEN=${shellToken} ORCA_GITEA_API_BASE_URL=https://shell.example`
    )
    setGiteaApiBaseUrlResolver(() => 'https://settings.example')
    // Nothing has run the shell yet: the first read starts it without waiting.
    const { config, firstRun } = await getGiteaAuthSnapshot()
    expect(config.token).toBeNull()
    expect(firstRun).toBeDefined()

    finishProfile()
    await firstRun
    expect(await getGiteaAuthConfig()).toEqual({
      apiBaseUrl: 'https://shell.example/api/v1',
      apiBaseUrlFromEnv: true,
      token: shellToken
    })

    vi.stubEnv('ORCA_GITEA_TOKEN', orcaToken)
    expect(await getGiteaAuthConfig()).toEqual({
      apiBaseUrl: 'https://settings.example/api/v1',
      apiBaseUrlFromEnv: false,
      token: orcaToken
    })
  })

  it('reroutes only inferred same-host remotes when the login shell exports a server URL', async () => {
    stubLoginShell('export ORCA_GITEA_API_BASE_URL=http://shell.example:3000/sub')
    setGiteaApiBaseUrlResolver(() => 'http://settings.example:4000')
    await resolveLoginShellEnvironment()

    const apiBases = [
      'git@shell.example:o/r.git',
      'git@settings.example:o/r.git',
      'https://other.example/o/r.git',
      'git@other.example:o/r.git'
    ].map((remote) => giteaApiBaseUrlForRepo(parseGiteaRepoRef(remote)!))
    expect(await Promise.all(apiBases)).toEqual([
      'http://shell.example:3000/sub/api/v1',
      'http://settings.example:4000/api/v1',
      'https://other.example/api/v1',
      'https://other.example/api/v1'
    ])
  })

  it('sends a login shell token only to the server set in Settings', async () => {
    stubLoginShell(`export ORCA_GITEA_TOKEN=${shellToken}`)
    setGiteaApiBaseUrlResolver(() => 'https://gitea.example')
    await resolveLoginShellEnvironment()
    const authorizationByOrigin: Record<string, string | null> = {}
    setMainHttpClient({
      fetch: async (input: string | URL, init?: RequestInit) => {
        const headers = new Headers(init?.headers)
        authorizationByOrigin[new URL(input).origin] = headers.get('authorization')
        return Response.json({})
      },
      proxySession: () => null
    })

    await requestJsonAtBase('https://gitea.example/api/v1', '/user')
    await requestJsonAtBase('https://elsewhere.example/api/v1', '/user')

    expect(authorizationByOrigin).toEqual({
      'https://gitea.example': `token ${shellToken}`,
      'https://elsewhere.example': null
    })
  })

  it('answers preflight while the login shell is still starting, then reads its token', async () => {
    const finishProfile = stubHeldLoginShell(`export ORCA_GITEA_TOKEN=${shellToken}`)
    stubClis({ git: 0, gh: 0, glab: 0 })
    setGiteaApiBaseUrlResolver(() => 'https://gitea.example')
    setMainHttpClient({
      fetch: async (input: string | URL) =>
        Response.json(new URL(input).pathname.endsWith('/user') ? { login: 'orca' } : {}),
      proxySession: () => null
    })

    // The profile cannot finish yet, so an answer here proves that nothing waited for it.
    const early = await runPreflightCheck()
    expect(early.gitea).toMatchObject({ tokenConfigured: false, loginShellPending: true })

    finishProfile()
    await resolveLoginShellEnvironment()
    const settled = await runPreflightCheck()
    expect(settled).toMatchObject({ gh: { authenticated: true }, glab: { authenticated: true } })
    expect(settled.gitea).toEqual({
      configured: true,
      authenticated: true,
      account: 'orca',
      baseUrl: 'https://gitea.example/api/v1',
      baseUrlFromEnv: false,
      tokenConfigured: true
    })
  })

  it('Create PR waits for the login shell only where the answer needs its token', async () => {
    const privateRepo = repoWithRemote('private', 'git@gitea.example:o/private.git')
    const readyRepo = repoWithRemote('ready', 'git@gitea.example:o/private-ready.git')
    const publicRepo = repoWithRemote('public', 'git@gitea.example:o/public.git')
    const githubRepo = repoWithRemote('github', 'https://github.com/o/r.git')
    const finishProfile = stubHeldLoginShell(`export ORCA_GITEA_TOKEN=${shellToken}`)
    stubClis({ gh: 1, glab: 1 })
    setGiteaApiBaseUrlResolver(() => 'https://gitea.example')
    setMainHttpClient({
      fetch: async (input: string | URL, init?: RequestInit) => {
        const { pathname } = new URL(input)
        const signedIn = new Headers(init?.headers).has('authorization')
        if (pathname.includes('/private') && !signedIn) {
          if (pathname.includes('/private-ready/')) {
            finishProfile()
          }
          return new Response(null, { status: 404 })
        }
        const pull = {
          number: 7,
          title: 'A',
          state: 'open',
          html_url: 'https://gitea.example/o/r/pulls/7',
          head: { ref: 'feature' }
        }
        return Response.json(pathname.endsWith('/pulls') ? [pull] : {})
      },
      proxySession: () => null
    })
    const card = { repoPath: privateRepo, branch: 'feature', executionHostId: 'local' } as const
    const createPr = { ...card, base: 'main', hasUpstream: true, ahead: 0, behind: 0 }
    const found = { blockedReason: 'existing_review', review: { number: 7 } }

    // The profile cannot finish yet, so these answers prove that nothing waited for it.
    await expect(getHostedReviewForBranch(card)).rejects.toThrow('HTTP 404')
    const early = [
      { ...createPr, branch: 'main' },
      { ...createPr, hasUncommittedChanges: true },
      { ...createPr, hasUpstream: false },
      { ...createPr, behind: 1 },
      { ...createPr, repoPath: publicRepo },
      { ...createPr, repoPath: githubRepo }
    ].map((args) => getHostedReviewCreationEligibility(args))
    expect(await Promise.all(early)).toMatchObject([
      { blockedReason: 'default_branch' },
      { blockedReason: 'dirty' },
      { blockedReason: 'no_upstream' },
      { blockedReason: 'needs_sync' },
      found,
      { provider: 'github' }
    ])

    // Its signed-out lookup lets the profile finish, so only a wait after that lookup can find the review.
    const ready = { ...createPr, repoPath: readyRepo }
    const waiting = [1, 2].map(() => getHostedReviewCreationEligibility(ready))
    expect(await Promise.all(waiting)).toMatchObject([found, found])
    await resolveLoginShellEnvironment()
    expect(await getHostedReviewForBranch(card)).toMatchObject({ number: 7 })
  })
})
