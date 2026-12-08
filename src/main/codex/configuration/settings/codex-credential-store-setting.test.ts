import { describe, expect, it } from 'vitest'
import { extractOrdinaryCodexSettings } from '../toml/config-toml-runtime-owned-sections'
import { applyMeasuredRuntimeOwnedConfig } from './codex-config-runtime-owned-values'
import {
  codexCredentialStoreMayBypassAuthJson,
  pinCodexFileCredentialStore
} from './codex-credential-store-setting'

const KEYRING_CONFIG =
  'model = "gpt-5"\ncli_auth_credentials_store = "keyring"\n\n[tui]\ntheme = "dark"\n'
const PINNED_LINE =
  'cli_auth_credentials_store = "file" # orca: managed homes keep Codex sign-ins in auth.json'

describe('Codex credential store setting', () => {
  it.each([
    ['no setting', 'model = "gpt-5"\n', false],
    ['file', 'cli_auth_credentials_store = "file"\n', false],
    ['keyring', 'cli_auth_credentials_store = "keyring"\n', true],
    ['auto', "cli_auth_credentials_store = 'auto' # comment\n", true],
    ['a profile-only setting', '[profiles.work]\ncli_auth_credentials_store = "keyring"\n', false]
  ])('reads %s as bypassing auth.json: %s', (_, config, expected) => {
    expect(codexCredentialStoreMayBypassAuthJson(config)).toBe(expected)
  })

  it('pins managed homes to file storage and keeps the pin out of ~/.codex', () => {
    const runtime = applyMeasuredRuntimeOwnedConfig(KEYRING_CONFIG, '/managed/home', null, false)
    expect(runtime).toBe(
      KEYRING_CONFIG.replace('cli_auth_credentials_store = "keyring"', PINNED_LINE)
    )
    expect(codexCredentialStoreMayBypassAuthJson(runtime)).toBe(false)
    expect(applyMeasuredRuntimeOwnedConfig(runtime, '/managed/home', runtime, false)).toBe(runtime)

    const seeded = extractOrdinaryCodexSettings(runtime)
    expect(seeded).not.toContain('cli_auth_credentials_store')
    expect(seeded).toContain('model = "gpt-5"')
    expect(seeded).toContain('theme = "dark"')
  })

  it('keeps CRLF line endings and leaves configs without the setting unchanged', () => {
    expect(
      pinCodexFileCredentialStore('a = 1\r\ncli_auth_credentials_store = "auto"\r\nb = 2\r\n')
    ).toBe(`a = 1\r\n${PINNED_LINE}\r\nb = 2\r\n`)
    expect(pinCodexFileCredentialStore('model = "gpt-5"\n')).toBe('model = "gpt-5"\n')
  })
})
