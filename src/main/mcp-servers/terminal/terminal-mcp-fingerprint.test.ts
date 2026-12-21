import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { setAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import {
  _resetSecretStoreForTests,
  setSecretStore
} from '../../../shared/secure-storage/secret-store'
import { commitBotToolOAuth, useBotToolCredentialsRoot } from '../../bots/bot-tool-credentials'
import { changeBotToolEntries } from '../../bots/bot-tools-file'
import { mcpServerDetails, updateMcpServer } from '../mcp-host-list'
import { currentTerminalMcpFingerprints, withTerminalMcpServers } from './terminal-mcp-launch'

const relay = {
  grant: async () => ({
    origin: 'http://127.0.0.1:4100',
    token: 'relay-token',
    identity: 'identity-key'
  })
}
let root = ''

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'mcp-terminal-fingerprint-'))
  useBotToolCredentialsRoot(join(root, 'credentials'))
  setSecretStore({
    isEncryptionAvailable: () => true,
    encryptString: (text) => Buffer.from(text, 'utf8'),
    decryptString: (cipher) => cipher.toString('utf8'),
    describeProtectionGap: () => null
  })
  const launcher = join(root, 'orca')
  writeFileSync(launcher, '#!/bin/sh\n')
  setAppEnvironment({
    getPath: () => root,
    getAppPath: () => root,
    getVersion: () => '0.0.0',
    isPackaged: () => true,
    getCliLauncherPath: () => launcher,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  })
})

afterEach(() => {
  useBotToolCredentialsRoot(null)
  _resetSecretStoreForTests()
  rmSync(root, { recursive: true, force: true })
})

async function launchedPane(folder: string) {
  const { pane } = await withTerminalMcpServers(
    {
      launchAgent: 'claude',
      command: 'claude',
      env: { PATH: '/usr/bin:/bin', CLAUDE_CONFIG_DIR: join(root, 'claude') },
      envToDelete: [],
      shell: 'posix',
      cwd: undefined,
      worktreeId: 'repo-1::/r',
      connectionId: undefined,
      isFreshLaunch: true,
      codexHome: null
    },
    { relay, hostFolder: folder }
  )
  if (!pane?.fingerprint) {
    throw new Error('expected a fingerprinted pane')
  }
  const current = async () =>
    (await currentTerminalMcpFingerprints([pane], { relay, hostFolder: folder })).get(pane)
  return { fingerprint: pane.fingerprint, current }
}

// The relay URL of a shared process stays the same across an edit; only its definition changes.
it('marks a terminal stale when a shared-process server it runs is edited', async () => {
  const folder = join(root, 'host')
  await changeBotToolEntries(folder, () => [
    {
      server: { name: 'pg', command: 'npx', args: ['pg-mcp@1'] },
      extras: { id: 'id-pg-000001', sharedProcess: true }
    }
  ])
  const { fingerprint, current } = await launchedPane(folder)
  expect(await current()).toBe(fingerprint)

  const { version } = await mcpServerDetails('id-pg-000001', folder)
  await updateMcpServer(
    'id-pg-000001',
    version,
    { name: 'pg', command: 'npx', args: ['pg-mcp@2'], env: [] },
    {},
    folder
  )
  expect(await current()).not.toBe(fingerprint)
})

// A background access-token refresh keeps the sign-in grant, so it must not restart the terminal.
it('keeps a terminal current when its server only refreshes an OAuth token', async () => {
  const folder = join(root, 'host')
  const url = 'https://oauth.example.test/mcp'
  await changeBotToolEntries(
    folder,
    () => [
      {
        server: { name: 'oauth', url, credential: 'cred-oauth-1' },
        extras: { id: 'id-oauth-0001' }
      }
    ],
    { credentials: new Map([['cred-oauth-1', { url, signIn: true }]]) }
  )
  const signIn = (accessToken: string) =>
    commitBotToolOAuth(folder, 'cred-oauth-1', () => ({
      url,
      grant: 1,
      record: { resource: url, tokens: { access_token: accessToken, token_type: 'Bearer' } }
    }))
  signIn('access-1')
  const { fingerprint, current } = await launchedPane(folder)

  signIn('access-2')
  expect(await current()).toBe(fingerprint)
})
