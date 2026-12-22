import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { _resetSecretStoreForTests, setSecretStore } from '../../shared/secure-storage/secret-store'
import {
  botToolCredentialsPath,
  changeBotToolCredentials,
  useBotToolCredentialsRoot
} from '../../main/bots/bot-tool-credentials'
import { botToolDetailsOf, resolveBotToolInput } from '../../main/bots/bot-tool-details'
import { applyBotToolConfigEdit, parseBotToolConfigEdit } from './bot-tool-config-edit'

it('keeps omitted masked values through an edit and removes only explicit nulls', () => {
  const headers = {
    name: 'notes',
    url: 'https://notes.example/mcp',
    headers: { Authorization: 'saved-token', 'X-Mode': 'old', 'X-Remove': 'obsolete' }
  }
  const headerEdit = parseBotToolConfigEdit('{"headers":{"x-mode":"new","x-remove":null}}')
  const headerInput = applyBotToolConfigEdit(
    botToolDetailsOf('.', headers, '').server,
    headerEdit,
    'darwin'
  )
  expect(resolveBotToolInput(headerInput, headers)).toEqual({
    name: 'notes',
    url: 'https://notes.example/mcp',
    transport: 'http',
    headers: { Authorization: 'saved-token', 'X-Mode': 'new' }
  })

  const env = {
    name: 'docs',
    command: 'docs-mcp',
    args: ['--stdio'],
    env: { TOKEN: 'saved-token', Mode: 'old' }
  }
  const envEdit = parseBotToolConfigEdit('{"env":{"MODE":"new"}}')
  const envInput = applyBotToolConfigEdit(botToolDetailsOf('.', env, '').server, envEdit, 'win32')
  expect(resolveBotToolInput(envInput, env, 'win32')).toEqual({
    name: 'docs',
    command: 'docs-mcp',
    args: ['--stdio'],
    env: { TOKEN: 'saved-token', Mode: 'new' }
  })
})

it('fails closed when a saved credential cannot open on this host', () => {
  const root = mkdtempSync(join(tmpdir(), 'bot-tool-config-edit-'))
  const folder = join(root, 'bot-home')
  const url = 'https://notes.example/mcp'
  const credential = 'cred-unreadable'
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const sealWith = (keychain: string) =>
    setSecretStore({
      isEncryptionAvailable: () => true,
      encryptString: (text) => Buffer.from(`${keychain}:${text}`, 'utf8'),
      decryptString: (cipher) => {
        const text = cipher.toString('utf8')
        if (!text.startsWith(`${keychain}:`)) {
          throw new Error('another keychain')
        }
        return text.slice(keychain.length + 1)
      },
      describeProtectionGap: () => null
    })
  try {
    useBotToolCredentialsRoot(root)
    sealWith('old-keychain')
    changeBotToolCredentials(
      folder,
      new Map([[credential, { url, headers: { Authorization: 'saved-token' } }]])
    )
    const server = { name: 'notes', url, transport: 'http' as const, credential }
    expect(botToolDetailsOf(folder, server, '').server).toMatchObject({
      headers: [{ key: 'Authorization', configured: true }]
    })

    sealWith('new-keychain')
    const unreadable = botToolDetailsOf(folder, server, '')
    expect(unreadable.server).toMatchObject({ headers: [], credentialUnreadable: true })
    for (const text of [
      '{"headers":{"X-Other":"new"}}',
      '{"headers":{"Authorization":null}}',
      '{"headers":{"Authorization":"replacement"}}'
    ]) {
      expect(() =>
        applyBotToolConfigEdit(unreadable.server, parseBotToolConfigEdit(text), 'darwin')
      ).toThrow(
        'The bot’s saved tool credentials are unreadable. Re-enter the tool’s values in the Orca app.'
      )
    }

    writeFileSync(
      botToolCredentialsPath(folder),
      JSON.stringify({ version: 2, credentials: { [credential]: { not: 'an envelope' } } })
    )
    const unparsed = botToolDetailsOf(folder, server, '')
    expect(unparsed.server).toMatchObject({ headers: [], credentialUnreadable: true })
    expect(() =>
      applyBotToolConfigEdit(
        unparsed.server,
        parseBotToolConfigEdit('{"headers":{"X-Other":"new"}}'),
        'darwin'
      )
    ).toThrow(/unreadable/)
  } finally {
    useBotToolCredentialsRoot(null)
    _resetSecretStoreForTests()
    warn.mockRestore()
    rmSync(root, { recursive: true, force: true })
  }
})

it('rejects a removal that would not change the tool', () => {
  const tool = { name: 'notes', url: 'https://notes.example/mcp' }
  for (const server of [
    botToolDetailsOf('.', { ...tool, headers: {} }, '').server,
    botToolDetailsOf('.', { ...tool, headers: { Authorization: 'saved' } }, '').server
  ]) {
    expect(() =>
      applyBotToolConfigEdit(
        server,
        parseBotToolConfigEdit('{"headers":{"X-Absent":null}}'),
        'darwin'
      )
    ).toThrow('The edit would not change the tool.')
  }
})
