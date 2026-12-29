import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parse as parseToml } from 'smol-toml'
import { expect, it } from 'vitest'
import {
  applyCodexRegistrationPromotions,
  planCodexRegistrationPromotion
} from '../settings/config-plugin-registration-promotion'
import { upsertPromotedSettingsInContent } from '../settings/codex-config-settings-upsert'
import {
  applyCodexManagedAuthStore,
  stripCodexManagedAuthStore
} from './config-toml-managed-auth-store'
import { applyMeasuredRuntimeOwnedConfig } from '../settings/codex-config-runtime-owned-values'
import { applyCodexSharedSqliteHome } from './config-toml-shared-sqlite-home'

it('keeps a BOM config valid TOML when adding the shared sqlite_home', () => {
  const applied = applyCodexSharedSqliteHome('\uFEFFmodel = "gpt-5"\r\n', '/shared/codex')

  expect(parseToml(applied)).toEqual({ sqlite_home: '/shared/codex', model: 'gpt-5' })
})

it('enforces file auth store and strips multiline workspace pins on BOM/CRLF managed configs', () => {
  const source = [
    '\uFEFFcli_auth_credentials_store = "keyring"',
    'forced_chatgpt_workspace_id = [',
    '  "ws-1",',
    '  "ws-2",',
    ']',
    'forced_login_method = "api"',
    'model = "gpt-5"',
    '[profiles.work]',
    'forced_login_method = "keep-nested"',
    ''
  ].join('\r\n')

  const applied = applyCodexManagedAuthStore(source)

  expect(parseToml(applied)).toEqual({
    cli_auth_credentials_store: 'file',
    model: 'gpt-5',
    profiles: { work: { forced_login_method: 'keep-nested' } }
  })
  expect(applyCodexManagedAuthStore(applied)).toBe(applied)
  expect(parseToml(stripCodexManagedAuthStore(applied))).toEqual({
    model: 'gpt-5',
    profiles: { work: { forced_login_method: 'keep-nested' } }
  })

  // Dropping a trailing CRLF assignment without a final newline must not leave a lone \r.
  const noTrailingNewline = 'model = "gpt-5"\r\nforced_login_method = "api"'
  expect(parseToml(applyCodexManagedAuthStore(noTrailingNewline))).toEqual({
    cli_auth_credentials_store: 'file',
    model: 'gpt-5'
  })

  // A multiline string containing the marker text must survive apply and strip intact.
  const markerInString =
    'instructions = """# orca: managed account home owns auth.json\nkeep me\n"""\n'
  const withString = applyCodexManagedAuthStore(markerInString)
  expect(parseToml(withString)).toEqual({
    cli_auth_credentials_store: 'file',
    instructions: '# orca: managed account home owns auth.json\nkeep me\n'
  })
  expect(parseToml(stripCodexManagedAuthStore(withString))).toEqual({
    instructions: '# orca: managed account home owns auth.json\nkeep me\n'
  })
})

it('forces the file auth store in an Orca account home but not in the shared home of the own login', () => {
  const user = 'cli_auth_credentials_store = "keyring"\n'
  const accountHome = '/data/orca/codex-accounts/a1/home'
  const sharedHome = '/data/orca/codex-runtime-home/home'
  const forced = applyMeasuredRuntimeOwnedConfig(user, accountHome, null, false)
  expect(parseToml(forced)).toEqual({ cli_auth_credentials_store: 'file' })
  expect(applyMeasuredRuntimeOwnedConfig(user, sharedHome, null, false)).toBe(user)
  // An accounts folder behind a symlink is stored under its resolved name.
  const resolvedHome = mkdtempSync(join(tmpdir(), 'logins-'))
  try {
    writeFileSync(join(resolvedHome, '.orca-managed-home'), 'a1\n')
    expect(applyMeasuredRuntimeOwnedConfig(user, resolvedHome, null, false)).toBe(forced)
  } finally {
    rmSync(resolvedHome, { recursive: true, force: true })
  }
  // A line an earlier build left in the shared home goes away.
  expect(applyMeasuredRuntimeOwnedConfig(forced, sharedHome, null, false)).toBe('')
})

it('keeps a BOM config valid TOML when promoting a setting or registration into it', () => {
  const withSetting = upsertPromotedSettingsInContent(
    '\uFEFF[features]\r\nshell_snapshot = true\r\n',
    new Map([['model', '"o3"']])
  )
  expect(parseToml(withSetting)).toEqual({ model: 'o3', features: { shell_snapshot: true } })

  const inlinePlugins = '\uFEFFplugins = { demo = { enabled = true } }\r\n'
  const withRegistration = applyCodexRegistrationPromotions(
    inlinePlugins,
    planCodexRegistrationPromotion(
      '[plugins.other]\r\nenabled = true\r\n',
      inlinePlugins,
      new Map()
    )
  )
  expect(parseToml(withRegistration)).toEqual({ plugins: { demo: { enabled: true } } })
})
