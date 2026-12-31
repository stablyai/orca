import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { runProcess } from '@orca/process-host'
import { resolveInfisicalBatch } from './infisical-secret-provider'
import { resolveInfisicalCliSessionBatch } from './infisical-cli-session-provider'
import { verifyInfisicalConnection } from './infisical-connection'
import { resolvePinnedInfisicalMachine, verifyInfisicalMachine } from './infisical-machine-http'
import { HostProjectSecretBindingStore } from './host-project-secret-binding-store'
import type { Project } from '#shared/project/project-types'

vi.mock('@orca/process-host', () => ({ runProcess: vi.fn() }))
vi.mock('@orca/process-host/windows-path-executable', () => ({
  resolveWindowsPathExecutableDetailedAsync: async (name: string) => ({
    resolved: name.endsWith('.cmd') ? 'C:\\trusted-tools\\infisical.cmd' : null,
    timedOut: false
  })
}))
vi.mock('@orca/process-host/windows-cmd-shim-resolution', () => ({
  resolveWindowsCmdShimAsync: async () => ({
    program: 'C:\\trusted-tools\\node.exe',
    prefixArgs: ['C:\\trusted-tools\\infisical.js']
  })
}))

it('preserves exact values without assigning hidden, ambiguous or unsolicited rows to bindings', async () => {
  vi.mocked(runProcess).mockResolvedValueOnce({
    code: 0,
    signal: null,
    timedOut: false,
    stderr: '',
    stdout: JSON.stringify([
      { secretKey: 'OTHER', secretValue: 'unsolicited' },
      { secretKey: 'DUP', secretValue: 'first' },
      { secretKey: 'EMPTY', secretValue: '' },
      { secretKey: 'MULTILINE', secretValue: ' line 1\nline 2\n' },
      { secretKey: 'DUP', secretValue: 'second' },
      { secretKey: 'MISSING', secretValue: '*not found*' },
      { secretKey: 'HIDDEN', secretValue: '<hidden-by-infisical>' },
      { secretKey: 'FLAGGED', secretValue: 'hidden', secretValueHidden: true }
    ])
  })
  const context = { infisicalProjectId: 'project-fixture', environment: 'dev', path: '/app' }
  const result = await resolveInfisicalBatch(
    [
      { ...context, name: 'TLS_CERT', secretKey: 'MULTILINE' },
      { ...context, name: 'SECOND_ALIAS', secretKey: 'MULTILINE' },
      { ...context, name: 'EMPTY', secretKey: 'EMPTY' },
      { ...context, name: 'DUP', secretKey: 'DUP' },
      { ...context, name: 'MISSING', secretKey: 'MISSING' },
      { ...context, name: 'HIDDEN', secretKey: 'HIDDEN' },
      { ...context, name: 'FLAGGED', secretKey: 'FLAGGED' },
      { ...context, name: 'OMITTED', secretKey: 'OMITTED' }
    ],
    { credentials: { INFISICAL_TOKEN: machineToken('synthetic-machine-token') } }
  )

  expect(Object.fromEntries(result.resolved)).toEqual({
    TLS_CERT: ' line 1\nline 2\n',
    SECOND_ALIAS: ' line 1\nline 2\n',
    EMPTY: ''
  })
  expect(Object.fromEntries(result.errors)).toEqual({
    DUP: 'Infisical secret is missing, hidden, or ambiguous',
    MISSING: 'Infisical secret is missing, hidden, or ambiguous',
    HIDDEN: 'Infisical secret is missing, hidden, or ambiguous',
    FLAGGED: 'Infisical secret is missing, hidden, or ambiguous',
    OMITTED: 'Infisical secret is missing, hidden, or ambiguous'
  })
})

it('keeps queries and credentials scoped to the intended environment and process', async () => {
  vi.stubEnv('TOKEN', 'unrelated-host-credential')
  vi.stubEnv('INFISICAL_DOMAIN', 'https://unrelated.example')
  const certificate = path.join(tmpdir(), 'trusted-ca.pem')
  vi.stubEnv('SSL_CERT_FILE', certificate)
  vi.stubEnv('SSL_CERT_DIR', './checkout-certificates')
  vi.stubEnv('HTTPS_PROXY', 'http://proxy.example:8080')
  try {
    vi.mocked(runProcess).mockImplementation(async ({ program, args = [], env, cwd }) => {
      expect(env?.TOKEN).toBeUndefined()
      expect(env?.INFISICAL_DOMAIN).toBeUndefined()
      expect(env?.HOME).toBe(cwd)
      expect(env?.SSL_CERT_FILE).toBe(certificate)
      expect(env?.SSL_CERT_DIR).toBeUndefined()
      expect(env?.HTTPS_PROXY).toBe('http://proxy.example:8080')
      expect(env?.INFISICAL_DISABLE_UPDATE_CHECK).toBe('1')
      expect(env?.INFISICAL_UNIVERSAL_AUTH_ACCESS_TOKEN).toBe(
        machineToken('synthetic-machine-token')
      )
      expect(args).not.toContain(machineToken('synthetic-machine-token'))
      expect(args).toContain('--domain=https://infisical.example')
      expect(args.slice(args.indexOf('--') + 1)).toEqual(['SAME_KEY'])
      if (process.platform === 'win32') {
        expect(program).toBe('C:\\trusted-tools\\node.exe')
        expect(args[0]).toBe('C:\\trusted-tools\\infisical.js')
      }
      const base = { signal: null, timedOut: false }
      if (args.includes('--env=prod')) {
        return {
          ...base,
          code: 1,
          stderr: '403 TokenError: jwt expired secret-from-error-output',
          stdout: ''
        }
      }
      expect(args).toContain('--env=dev')
      return {
        ...base,
        code: 0,
        stderr: '',
        stdout: '[{"secretKey":"SAME_KEY","secretValue":"dev-value"}]'
      }
    })
    const shared = { infisicalProjectId: 'fixture', path: '/', secretKey: 'SAME_KEY' }
    const result = await resolveInfisicalBatch(
      [
        { ...shared, name: 'DEV', environment: ' dev ', secretKey: ' SAME_KEY ' },
        { ...shared, name: 'PROD', environment: 'prod' },
        { ...shared, name: 'INVALID', environment: 'dev', secretKey: '--all' }
      ],
      {
        domain: ' https://infisical.example/api/ ',
        credentials: {
          INFISICAL_UNIVERSAL_AUTH_ACCESS_TOKEN: ' ',
          INFISICAL_TOKEN: machineToken('synthetic-machine-token')
        }
      }
    )
    expect(Object.fromEntries(result.resolved)).toEqual({ DEV: 'dev-value' })
    expect(Object.fromEntries(result.errors)).toEqual({
      INVALID: 'Invalid Infisical secret reference',
      PROD: 'Infisical authentication failed or expired'
    })
  } finally {
    vi.unstubAllEnvs()
    vi.mocked(runProcess).mockReset()
  }
})

it('rejects line separators in a trusted host URL before invoking the CLI', async () => {
  const result = await resolveInfisicalBatch(
    [{ name: 'DB', infisicalProjectId: 'fixture', environment: 'dev', path: '/', secretKey: 'DB' }],
    {
      domain: 'https://infisical.example\u2028',
      credentials: { INFISICAL_TOKEN: machineToken('synthetic-only') }
    }
  )
  expect(result.resolved.size).toBe(0)
  expect(result.errors.get('DB')).toBe('Invalid Infisical host domain')
})

it('classifies a 403 unverifiable token signature from another instance as an auth failure', async () => {
  vi.mocked(runProcess).mockResolvedValueOnce({
    code: 1,
    signal: null,
    timedOut: false,
    stdout: '',
    stderr:
      "Response Code: 403 Forbidden\nMessage: The access token's signature could not be verified. It may have been issued by a different Infisical instance."
  })
  const result = await resolveInfisicalBatch(
    [
      {
        name: 'API_KEY',
        infisicalProjectId: 'fixture',
        environment: 'dev',
        path: '/',
        secretKey: 'API_KEY'
      }
    ],
    {
      domain: 'https://eu.infisical.com',
      credentials: { INFISICAL_TOKEN: machineToken('synthetic-only') }
    }
  )
  expect(result.resolved.size).toBe(0)
  expect(result.errors.get('API_KEY')).toBe('Infisical authentication failed or expired')
})

function machineToken(signature: string): string {
  const claims = Buffer.from('{"authTokenType":"identityAccessToken","exp":4102444800}').toString(
    'base64url'
  )
  return `eyJhbGciOiJ0ZXN0In0.${claims}.${signature}`
}

const sessionScope = { infisicalProjectId: 'fixture', environment: 'dev', path: '/backend' }
const sessionHost = { profile: 'demo-eu' }
const sessionVerified = {
  principalType: 'user',
  status: 'authenticated',
  profile: 'demo-eu',
  domain: 'https://eu.infisical.com',
  userId: 'synthetic-user',
  token: { exp: 4_102_444_800 },
  verification: { state: 'verified' }
}

function cliOutput(stdout = '', stderr = '', code = 0) {
  return { code, stdout, stderr, signal: null, timedOut: false }
}

it('verifies a self-hosted profile without a host pin and refuses a different pinned instance', async () => {
  const domain = 'https://infisical.example.invalid'
  vi.stubEnv('INFISICAL_DOMAIN', undefined)
  let statusCalls = 0
  const command = vi.mocked(runProcess)
  command.mockImplementation(async ({ args = [] }) => {
    if (args.includes('current')) {
      return cliOutput(`Profile: demo-eu\nDomain: ${domain}\n`)
    }
    statusCalls++
    return cliOutput(JSON.stringify({ sessions: [{ ...sessionVerified, domain }] }))
  })
  try {
    expect(
      await verifyInfisicalConnection({ mode: 'cli-session', profile: 'demo-eu' })
    ).toMatchObject({ status: 'verified', profile: 'demo-eu' })
    vi.stubEnv('INFISICAL_DOMAIN', 'https://eu.infisical.com')
    expect(
      await verifyInfisicalConnection({ mode: 'cli-session', profile: 'demo-eu' })
    ).toMatchObject({ status: 'domain-untrusted' })
    expect(statusCalls).toBe(1)
  } finally {
    command.mockReset()
    vi.unstubAllEnvs()
  }
})

it('honors legacy verification proxy and CA but skips all I/O for expired machine JWTs', async () => {
  const domain = 'https://eu.infisical.com'
  const context = { mode: 'machine', domain, environmentBacked: true } as const
  const token = machineToken('synthetic-only')
  const expired = `eyJhbGciOiJ0ZXN0In0.${Buffer.from('{"authTokenType":"identityAccessToken","exp":1}').toString('base64url')}.signature`
  const personal = `eyJhbGciOiJ0ZXN0In0.${Buffer.from('{"authTokenType":"accessToken","exp":4102444800}').toString('base64url')}.signature`
  const certificate = path.join(tmpdir(), 'synthetic-ca.pem')
  const command = vi.mocked(runProcess)
  vi.stubEnv('HTTPS_PROXY', 'http://proxy.example.invalid:8080')
  vi.stubEnv('SSL_CERT_FILE', certificate)
  let calls = 0
  command.mockImplementation(async ({ env, args = [], cwd }) => {
    calls++
    if (
      args.includes(token) ||
      env?.INFISICAL_TOKEN !== token ||
      env.SSL_CERT_FILE !== certificate ||
      env.HOME !== cwd ||
      env.HTTPS_PROXY !== 'http://proxy.example.invalid:8080'
    ) {
      return cliOutput('', '', 1)
    }
    return cliOutput(
      JSON.stringify({
        sessions: [
          {
            principalType: 'machine-identity',
            status: 'authenticated',
            domain,
            verification: { state: 'verified' }
          }
        ]
      })
    )
  })
  try {
    expect(await verifyInfisicalConnection({ ...context, token: expired })).toEqual({
      status: 'token-rejected'
    })
    expect(await verifyInfisicalConnection({ ...context, token: personal })).toEqual({
      status: 'token-rejected'
    })
    expect(
      (
        await resolveInfisicalBatch([{ ...sessionScope, secretKey: 'DB', name: 'DB' }], {
          domain,
          credentials: { INFISICAL_TOKEN: personal }
        })
      ).resolved.size
    ).toBe(0)
    expect(await verifyInfisicalConnection({ ...context, token })).toEqual({ status: 'verified' })
    expect(calls).toBe(1)
  } finally {
    command.mockReset()
    vi.unstubAllEnvs()
  }
})

it('bounds pinned HTTP requests, rejects mismatched scope, and never starts extra work after the deadline', async () => {
  const domain = 'https://eu.infisical.com'
  const token = machineToken('synthetic-only')
  const queries = ['FIRST', 'SECOND', 'THIRD'].map((name) => ({
    ...sessionScope,
    secretKey: name,
    name
  }))
  let requests = 0
  let active = 0
  let peak = 0
  vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
    if (init.redirect !== 'error' || url.origin !== domain) {
      throw new Error('Unpinned machine request')
    }
    requests++
    active++
    peak = Math.max(peak, active)
    await Promise.resolve()
    active--
    if (url.pathname.endsWith('/FIRST')) {
      return Response.json(
        {
          message: 'The access token signature could not be verified'
        },
        { status: 403 }
      )
    }
    return Response.json({
      secret: {
        secretKey: url.pathname.split('/').at(-1),
        secretValue: 'discard-this',
        environment: 'wrong-scope'
      }
    })
  })
  try {
    expect(
      (await resolvePinnedInfisicalMachine(queries, domain, token, Date.now() - 1)).errors.size
    ).toBe(3)
    expect(requests).toBe(0)
    const result = await resolvePinnedInfisicalMachine(queries, domain, token)
    expect(result.resolved.size).toBe(0)
    expect(result.errors.get('FIRST')).toBe('Infisical authentication failed or expired')
    expect(result.errors.get('SECOND')).toBe('Invalid Infisical CLI response')
    expect(peak).toBe(2)
  } finally {
    vi.unstubAllGlobals()
  }
})

it('treats a cancelled machine identity response body as a network failure', async () => {
  const controller = new AbortController()
  vi.stubGlobal(
    'fetch',
    async () =>
      new Response(
        new ReadableStream({
          pull(stream) {
            controller.abort()
            stream.error(new DOMException('Aborted', 'AbortError'))
          }
        })
      )
  )
  expect(
    await verifyInfisicalMachine(
      'https://eu.infisical.com',
      machineToken('synthetic'),
      controller.signal
    )
  ).toEqual({ status: 'network' })
})

it('discovers the active personal profile without listing other profiles or forwarding machine credentials', async () => {
  vi.stubEnv('INFISICAL_TOKEN', 'synthetic-inherited-token')
  vi.stubEnv('INFISICAL_PROFILE', 'foreign-profile')
  vi.stubEnv('INFISICAL_DOMAIN', 'https://eu.infisical.com')
  const command = vi.mocked(runProcess)
  let observedProfile: string | undefined
  let listRequests = 0
  command.mockImplementation(async ({ args = [], env }) => {
    if (env?.INFISICAL_TOKEN || env?.INFISICAL_PROFILE) {
      return cliOutput('', '', 1)
    }
    if (args.includes('current') && args.includes('--plain')) {
      return cliOutput('demo-eu\n')
    }
    if (args.includes('list')) {
      listRequests++
      return cliOutput(
        `CURRENT  NAME     EMAIL          ORGANIZATION  SESSION  DOMAIN  DIRECTORY SCOPES\n*        demo-eu  omitted@test   Fixture       valid    example /private/example\n         demo-us  omitted@test   Fixture       valid    example -\n`
      )
    }
    if (args.includes('current') && args.includes('--profile=demo-eu')) {
      return cliOutput('Profile: demo-eu\nDomain: https://eu.infisical.com\n')
    }
    if (args.includes('status')) {
      observedProfile = args.find((item) => item.startsWith('--profile='))
      return cliOutput(
        JSON.stringify({ sessions: [{ ...sessionVerified, verification: { state: 'unknown' } }] })
      )
    }
    throw new Error('Unexpected CLI command')
  })
  try {
    await expect(verifyInfisicalConnection({ mode: 'cli-session' })).resolves.toEqual({
      status: 'network',
      profile: 'demo-eu',
      profiles: undefined
    })
    expect(observedProfile).toBe('--profile=demo-eu')
    expect(listRequests).toBe(0)
    await expect(
      verifyInfisicalConnection({ mode: 'cli-session', profile: 'demo-eu', listProfiles: true })
    ).resolves.toEqual({
      status: 'network',
      profile: 'demo-eu',
      profiles: ['demo-eu', 'demo-us']
    })
    expect(listRequests).toBe(1)
  } finally {
    command.mockReset()
    vi.unstubAllEnvs()
  }
})

it('drops an in-flight personal read when the host changes authentication and rechecks after logout', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'orca-infisical-auth-switch-'))
  const store = new HostProjectSecretBindingStore(path.join(dir, 'bindings.json'))
  const connectors = { infisical: { ...sessionScope, enabled: true } }
  const project: Project = {
    id: 'synthetic-project',
    displayName: 'Synthetic',
    sourceRepoIds: [],
    badgeColor: '',
    createdAt: 1,
    updatedAt: 1,
    config: { secretConnectors: connectors }
  }
  const read = () =>
    store.resolveEnv({
      projectId: project.id,
      projectRevision: project,
      connectors,
      declarations: [{ name: 'DB' }]
    })
  const select = (mode: 'machine' | 'cli-session') =>
    store.setInfisicalAuth(
      {
        projectId: project.id,
        ...sessionScope,
        selection: mode === 'machine' ? { mode } : { mode, profile: 'demo-eu' }
      },
      () => project
    )
  let loggedIn = true
  let holdNextExport = false
  const exporting = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  vi.stubEnv('INFISICAL_DOMAIN', 'https://eu.infisical.com')
  vi.stubEnv('INFISICAL_UNIVERSAL_AUTH_ACCESS_TOKEN', machineToken('synthetic-machine-token'))
  vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
    if (url.origin !== sessionVerified.domain || init.redirect !== 'error') {
      throw new Error('Unpinned machine request')
    }
    return Response.json({ secret: { secretKey: 'DB', secretValue: 'machine-value' } })
  })
  try {
    await store.setBinding(
      { projectId: project.id, kind: 'infisical', name: 'DB', secretKey: 'DB' },
      connectors
    )
    vi.mocked(runProcess).mockImplementation(async ({ args = [] }) => {
      if (args.includes('status')) {
        return cliOutput(JSON.stringify({ sessions: loggedIn ? [sessionVerified] : [] }))
      }
      if (args.includes('export')) {
        if (holdNextExport) {
          exporting.resolve()
          await release.promise
        }
        return cliOutput('[["DB","personal-value",false]]')
      }
      return cliOutput('[{"secretKey":"DB","secretValue":"machine-value"}]')
    })
    expect((await read()).resolvedEnv).toEqual({ DB: 'machine-value' })
    await select('cli-session')
    expect((await read()).resolvedEnv).toEqual({ DB: 'personal-value' })
    loggedIn = false
    const loggedOut = await read()
    expect(loggedOut.resolvedEnv).toEqual({})
    expect(loggedOut.entries[0]?.error).toContain('infisical login')
    loggedIn = true
    await store.setBinding(
      {
        projectId: project.id,
        kind: 'host-env',
        name: 'AUX',
        envVarName: 'INFISICAL_SYNTHETIC_AUX'
      },
      connectors
    )
    vi.stubEnv('INFISICAL_SYNTHETIC_AUX', 'aux-value')
    const refused = await store.resolveEnv({
      projectId: project.id,
      projectRevision: project,
      connectors,
      declarations: [{ name: 'DB', stage: 'build' }, { name: 'AUX' }],
      allowInfisicalCliSession: false
    })
    expect(refused.resolvedEnv).toEqual({ AUX: 'aux-value' })
    expect(refused.ready).toBe(true)

    holdNextExport = true
    const ongoing = read()
    await Promise.race([exporting.promise, ongoing])
    vi.stubEnv('INFISICAL_UNIVERSAL_AUTH_ACCESS_TOKEN', machineToken('synthetic-rotated-token'))
    const otherProject = { ...project, id: 'other-project' }
    await store.setBinding(
      {
        projectId: otherProject.id,
        kind: 'infisical',
        name: 'DB',
        secretKey: 'DB'
      },
      connectors
    )
    expect(
      (
        await store.resolveEnv({
          projectId: otherProject.id,
          projectRevision: otherProject,
          connectors,
          declarations: [{ name: 'DB' }]
        })
      ).resolvedEnv
    ).toEqual({ DB: 'machine-value' })
    release.resolve()
    expect((await ongoing).resolvedEnv).toEqual({ DB: 'personal-value' })

    const switched = Promise.withResolvers<void>()
    const switchRelease = Promise.withResolvers<void>()
    vi.mocked(runProcess).mockImplementation(async ({ args = [] }) => {
      if (args.includes('status')) {
        return cliOutput(JSON.stringify({ sessions: [sessionVerified] }))
      }
      if (args.includes('export')) {
        switched.resolve()
        await switchRelease.promise
        return cliOutput('[["DB","personal-value",false]]')
      }
      return cliOutput('[{"secretKey":"DB","secretValue":"machine-value"}]')
    })
    const personal = read()
    await Promise.race([switched.promise, personal])
    try {
      await select('machine')
    } finally {
      switchRelease.resolve()
    }
    expect((await personal).resolvedEnv).toEqual({})
    expect((await read()).resolvedEnv).toEqual({ DB: 'machine-value' })
  } finally {
    vi.unstubAllGlobals()
    release.resolve()
    vi.unstubAllEnvs()
    vi.mocked(runProcess).mockReset()
    await rm(dir, { recursive: true, force: true })
  }
})

it('recovers requested aliases after a denied key and confines personal authentication to the CLI', async () => {
  vi.stubEnv('INFISICAL_TOKEN', machineToken('synthetic-machine-token'))
  vi.stubEnv('INFISICAL_UNIVERSAL_AUTH_ACCESS_TOKEN', machineToken('synthetic-primary-token'))
  vi.stubEnv('INFISICAL_PROFILE', 'wrong-account')
  vi.stubEnv('INFISICAL_ORG', 'wrong-org')
  vi.stubEnv('INFISICAL_DOMAIN', 'http://wrong.example')
  let templatePath: string | undefined
  try {
    vi.mocked(runProcess).mockImplementation(async ({ args = [], cwd, env }) => {
      expect(env?.INFISICAL_TOKEN).toBeUndefined()
      expect(env?.INFISICAL_UNIVERSAL_AUTH_ACCESS_TOKEN).toBeUndefined()
      expect(env?.INFISICAL_PROFILE).toBeUndefined()
      expect(env?.INFISICAL_ORG).toBeUndefined()
      expect(env?.INFISICAL_DOMAIN).toBeUndefined()
      expect(env?.HOME).not.toBe(cwd)
      expect(args).toContain('--profile=demo-eu')
      if (args.includes('current')) {
        return cliOutput('Profile: demo-eu\nDomain: https://eu.infisical.com\n')
      }
      expect(args).toContain('--domain=https://eu.infisical.com')
      if (args.includes('status')) {
        return cliOutput(JSON.stringify({ sessions: [sessionVerified] }))
      }
      expect(args).toContain('export')
      expect(args).toContain('--projectId=fixture')
      expect(args).toContain('--env=dev')
      expect(args).toContain('--path=/backend')
      const templateArg = args.find((arg) => arg.startsWith('--template='))
      if (!templateArg) {
        return cliOutput('', 'Unexpected full export', 1)
      }
      templatePath = templateArg.slice('--template='.length)
      const template = await readFile(templatePath, 'utf8')
      if (template.includes('getSecretByName "fixture" "dev" "/backend" "DENIED"')) {
        return cliOutput('', 'Response Code: 403 Forbidden synthetic-sensitive-detail', 1)
      }
      expect(template).toMatch(/toJson \$secret\.Value/)
      const rows = [
        ['MULTILINE', 'line 1\nline 2\n', false],
        ['EMPTY', '', false]
      ].filter(([key]) => template.includes(`getSecretByName "fixture" "dev" "/backend" "${key}"`))
      return cliOutput(JSON.stringify(rows))
    })
    const result = await resolveInfisicalCliSessionBatch(
      [
        { ...sessionScope, name: 'API_CERT', secretKey: 'MULTILINE' },
        { ...sessionScope, name: 'CERT_ALIAS', secretKey: 'MULTILINE' },
        { ...sessionScope, name: 'EMPTY', secretKey: 'EMPTY' },
        { ...sessionScope, name: 'DENIED', secretKey: 'DENIED' }
      ],
      sessionHost
    )
    expect(Object.fromEntries(result.resolved)).toEqual({
      API_CERT: 'line 1\nline 2\n',
      CERT_ALIAS: 'line 1\nline 2\n',
      EMPTY: ''
    })
    expect(Object.fromEntries(result.errors)).toEqual({ DENIED: 'Infisical access denied' })
    await expect(stat(templatePath!)).rejects.toMatchObject({ code: 'ENOENT' })
  } finally {
    vi.unstubAllEnvs()
    vi.mocked(runProcess).mockReset()
  }
})

it.each([
  { ...sessionVerified, profile: 'another-profile' },
  { ...sessionVerified, token: { exp: 1 } },
  { ...sessionVerified, verification: { state: 'unknown' } }
])('rejects unusable successful status responses before exporting', async (session) => {
  try {
    vi.mocked(runProcess).mockImplementation(async ({ args = [] }) =>
      args.includes('status')
        ? cliOutput(JSON.stringify({ sessions: [session] }))
        : cliOutput('[["API_KEY","wrong-account-value",false]]')
    )
    const result = await resolveInfisicalCliSessionBatch(
      [{ ...sessionScope, name: 'API_KEY', secretKey: 'API_KEY' }],
      { ...sessionHost, domain: 'https://eu.infisical.com' }
    )
    expect(result.resolved.size).toBe(0)
    expect(result.errors.get('API_KEY')).toContain('infisical login')
    expect(vi.mocked(runProcess).mock.calls.some(([spec]) => spec.args?.includes('export'))).toBe(
      false
    )
  } finally {
    vi.mocked(runProcess).mockReset()
  }
})

it.each([
  {
    exportResult: { ...cliOutput('[["API_KEY","partial"'), outputTruncated: true },
    expected: 'Invalid Infisical CLI response'
  },
  { exportResult: { ...cliOutput(), timedOut: true }, expected: 'Infisical CLI query timed out' },
  {
    exportResult: cliOutput('[["UNSOLICITED","wrong-value",false]]'),
    expected: 'Invalid Infisical CLI response'
  },
  {
    exportResult: cliOutput('[["API_KEY","<hidden-by-infisical>",false]]'),
    expected: 'Infisical secret is missing, hidden, or ambiguous'
  },
  {
    exportResult: cliOutput('[["API_KEY","from-previous-session",false]]'),
    expected: 'infisical login'
  }
])(
  'discards unusable template output or values from a changed login',
  async ({ exportResult, expected }) => {
    try {
      vi.mocked(runProcess)
        .mockResolvedValueOnce(cliOutput(JSON.stringify({ sessions: [sessionVerified] })))
        .mockResolvedValueOnce(exportResult)
        .mockResolvedValueOnce(cliOutput(JSON.stringify({ sessions: [] })))
      const result = await resolveInfisicalCliSessionBatch(
        [{ ...sessionScope, name: 'API_KEY', secretKey: 'API_KEY' }],
        { ...sessionHost, domain: 'https://eu.infisical.com' }
      )
      expect(result.resolved.size).toBe(0)
      expect(result.errors.get('API_KEY')).toContain(expected)
    } finally {
      vi.mocked(runProcess).mockReset()
    }
  }
)
