import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../network/http-client'
import { resolveLoginShellEnvironment } from '../startup/shell-environment/login-shell-environment'
import { requestJsonAtBase } from './api-request'
import { _resetPreflightCache } from '../preflight/agent-detection'
import { getGiteaAuthConfig, getGiteaAuthSnapshot, setGiteaApiBaseUrlResolver } from './auth-config'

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
})
