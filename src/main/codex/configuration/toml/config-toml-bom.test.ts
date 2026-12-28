import { parse as parseToml } from 'smol-toml'
import { expect, it } from 'vitest'
import {
  applyCodexRegistrationPromotions,
  planCodexRegistrationPromotion
} from '../settings/config-plugin-registration-promotion'
import { upsertPromotedSettingsInContent } from '../settings/codex-config-settings-upsert'
import { applyCodexSharedSqliteHome } from './config-toml-shared-sqlite-home'

it('keeps a BOM config valid TOML when adding the shared sqlite_home', () => {
  const applied = applyCodexSharedSqliteHome('\uFEFFmodel = "gpt-5"\r\n', '/shared/codex')

  expect(parseToml(applied)).toEqual({ sqlite_home: '/shared/codex', model: 'gpt-5' })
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
