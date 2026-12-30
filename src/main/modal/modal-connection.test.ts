import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import type * as Os from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ProcessResult, ProcessSpec } from '@orca/process-host/process-spec'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { _resetSecretStoreForTests, setSecretStore } from '#shared/secure-storage/secret-store'

const homeState = vi.hoisted(() => ({ dir: '' }))

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof Os>()
  return { ...actual, homedir: () => homeState.dir }
})
vi.mock('../network/configured-proxy-child-env', () => ({
  withConfiguredProxyEnv: (env: NodeJS.ProcessEnv) => env
}))

import {
  connectModal,
  getModalConnectionStatus,
  listConnectedModalContainers
} from './modal-connection'

const TOKEN = { tokenId: 'ak-TESTID', tokenSecret: 'as-TESTSECRET' }
const TOKEN_INFO = [
  '(Using MODAL_TOKEN_ID and MODAL_TOKEN_SECRET environment variables)',
  'Token: ak-TESTID',
  'Name: laptop',
  'Workspace: acme-ml (ac-12345)',
  'User: dev (us-67890)',
  ''
].join('\n')

const ok = (stdout: string): ProcessResult => ({
  code: 0,
  signal: null,
  stdout,
  stderr: '',
  timedOut: false
})
const failed = (stderr: string): ProcessResult => ({
  code: 1,
  signal: null,
  stdout: '',
  stderr,
  timedOut: false
})

/** Stands in for the `modal` command: accepts only the one token, like Modal's API does. */
function fakeModalCli(containersJson = '[]') {
  const calls: ProcessSpec[] = []
  const run = async (spec: ProcessSpec): Promise<ProcessResult> => {
    calls.push(spec)
    if (
      spec.env?.MODAL_TOKEN_ID !== TOKEN.tokenId ||
      spec.env?.MODAL_TOKEN_SECRET !== TOKEN.tokenSecret
    ) {
      return failed(`AuthError: Token ${spec.env?.MODAL_TOKEN_SECRET} is invalid`)
    }
    return spec.args?.[0] === 'token' ? ok(TOKEN_INFO) : ok(containersJson)
  }
  return { calls, deps: { run, resolveProgram: async () => '/opt/bin/modal', env: {} } }
}

/** The pair in the saved file, unsealed the way this file's secret store seals it. */
function savedToken(): unknown {
  const saved = readFileSync(join(homeState.dir, '.orca', 'modal-token.enc'), 'utf8')
  const sealed = Buffer.from(saved.slice('orca-modal-token:v1:encrypted:'.length), 'base64')
  return JSON.parse(Buffer.from(sealed.toString(), 'hex').toString('utf8'))
}

describe('Modal connection through a faked modal CLI', () => {
  beforeEach(() => {
    homeState.dir = mkdtempSync(join(tmpdir(), 'orca-modal-'))
    setSecretStore({
      isEncryptionAvailable: () => true,
      encryptString: (plaintext) => Buffer.from(Buffer.from(plaintext).toString('hex')),
      decryptString: (ciphertext) => Buffer.from(ciphertext.toString(), 'hex').toString('utf8'),
      describeProtectionGap: () => null
    })
  })

  afterEach(() => {
    _resetSecretStoreForTests()
    rmSync(homeState.dir, { recursive: true, force: true })
  })

  it('hands the secret to modal only through the environment and saves it sealed', async () => {
    const cli = fakeModalCli()
    const inherited = {
      PATH: '/usr/bin',
      MODAL_ACCESS_TOKEN: 'other',
      modal_profile: 'work',
      MODAL_SERVER_URL: 'https://elsewhere.example',
      MODAL_OVERRIDE_HEADERS: 'x-modal-token-id:ak-OTHER',
      MODAL_IS_REMOTE: '1'
    }

    await expect(connectModal(TOKEN, { ...cli.deps, env: inherited })).resolves.toEqual({
      ok: true,
      account: { tokenId: 'ak-TESTID', workspace: 'acme-ml', identity: 'dev' }
    })

    expect(cli.calls).toHaveLength(1)
    expect(cli.calls[0].program).toBe('/opt/bin/modal')
    expect(cli.calls[0].args).toEqual(['token', 'info'])
    expect(cli.calls[0].env).toEqual({
      PATH: '/usr/bin',
      MODAL_CONFIG_PATH: join(homeState.dir, '.orca', 'modal-cli-no-config.toml'),
      MODAL_TOKEN_ID: 'ak-TESTID',
      MODAL_TOKEN_SECRET: 'as-TESTSECRET',
      NO_COLOR: '1'
    })
    const saved = readFileSync(join(homeState.dir, '.orca', 'modal-token.enc'), 'utf8')
    expect(saved.startsWith('orca-modal-token:v1:encrypted:')).toBe(true)
    expect(Buffer.from(saved.split(':').at(-1) ?? '', 'base64').toString('utf8')).not.toContain(
      'as-TESTSECRET'
    )
    expect(savedToken()).toEqual({ tokenId: 'ak-TESTID', tokenSecret: 'as-TESTSECRET' })
    await expect(getModalConnectionStatus(cli.deps)).resolves.toEqual({
      connected: true,
      credentialProtection: 'sealed',
      check: { ok: true, account: { tokenId: 'ak-TESTID', workspace: 'acme-ml', identity: 'dev' } }
    })
  })

  it('keeps the working token when a new one is rejected, and never echoes the rejected secret', async () => {
    const cli = fakeModalCli('[{"container_id":"ta-1"}]')
    await connectModal(TOKEN, cli.deps)

    const rejected = await connectModal({ tokenId: 'ak-TYPO', tokenSecret: 'as-TYPO' }, cli.deps)

    expect(rejected).toEqual({
      ok: false,
      code: 'tokenRejected',
      error: 'Modal rejected this token. Check the token id and secret, then try again.',
      detail: 'AuthError: Token <token secret> is invalid'
    })
    // A new id with the old secret is a different token, so it must not be saved either.
    await expect(
      connectModal({ tokenId: 'ak-OTHERID', tokenSecret: 'as-TESTSECRET' }, cli.deps)
    ).resolves.toMatchObject({ ok: false, code: 'tokenRejected' })
    expect(savedToken()).toEqual({ tokenId: 'ak-TESTID', tokenSecret: 'as-TESTSECRET' })
    await expect(listConnectedModalContainers({}, cli.deps)).resolves.toEqual({
      ok: true,
      containers: [{ containerId: 'ta-1', appId: null, appName: null, startedAt: null }]
    })
  })

  it('reads the container list modal prints, skipping rows it cannot read', async () => {
    const cli = fakeModalCli(
      JSON.stringify([
        {
          container_id: 'ta-01JK47GVDMWMGPH8MQ0EW30Y25',
          app_id: 'ap-FSuhQ4LpvNAt5b6mKi1CDw',
          app_name: 'my-sandboxes',
          start_time: '2026-12-28 16:02:11-05:00'
        },
        { container_id: 'ta-PENDING', app_id: 'ap-2', app_name: '', start_time: 'Pending' },
        { app_id: 'ap-no-container' }
      ])
    )
    await connectModal(TOKEN, cli.deps)

    await expect(listConnectedModalContainers({ environment: 'main' }, cli.deps)).resolves.toEqual({
      ok: true,
      containers: [
        {
          containerId: 'ta-01JK47GVDMWMGPH8MQ0EW30Y25',
          appId: 'ap-FSuhQ4LpvNAt5b6mKi1CDw',
          appName: 'my-sandboxes',
          startedAt: '2026-12-28 16:02:11-05:00'
        },
        { containerId: 'ta-PENDING', appId: 'ap-2', appName: null, startedAt: null }
      ]
    })
    expect(cli.calls.at(-1)?.args).toEqual(['container', 'list', '--json', '--env', 'main'])
  })

  it('says why nothing is listed: not connected, modal not installed, or an unreadable answer', async () => {
    const cli = fakeModalCli('Active Containers in environment: main')
    await expect(listConnectedModalContainers({}, cli.deps)).resolves.toMatchObject({
      ok: false,
      code: 'notConnected'
    })
    expect(cli.calls).toHaveLength(0)

    await expect(
      connectModal(TOKEN, { ...cli.deps, resolveProgram: async () => null })
    ).resolves.toMatchObject({ ok: false, code: 'cliMissing' })
    await expect(getModalConnectionStatus(cli.deps)).resolves.toEqual({ connected: false })

    await connectModal(TOKEN, cli.deps)
    await expect(listConnectedModalContainers({}, cli.deps)).resolves.toMatchObject({
      ok: false,
      code: 'unexpectedAnswer'
    })
  })
})
