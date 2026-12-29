import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { runProcess } from '@orca/process-host'
import { resolveInfisicalBatch } from './infisical-secret-provider'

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
    { credentials: { INFISICAL_TOKEN: 'synthetic-machine-token' } }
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
      expect(env?.INFISICAL_UNIVERSAL_AUTH_ACCESS_TOKEN).toBe('synthetic-machine-token')
      expect(args).not.toContain('synthetic-machine-token')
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
          INFISICAL_TOKEN: 'synthetic-machine-token'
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
      credentials: { INFISICAL_TOKEN: 'synthetic-only' }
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
      credentials: { INFISICAL_TOKEN: 'synthetic-only' }
    }
  )
  expect(result.resolved.size).toBe(0)
  expect(result.errors.get('API_KEY')).toBe('Infisical authentication failed or expired')
})
