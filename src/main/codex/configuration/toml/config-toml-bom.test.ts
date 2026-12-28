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

it('keeps a BOM config valid TOML when promoting top-level and table settings', () => {
  const updatedKey = upsertPromotedSettingsInContent(
    '\uFEFFmodel = "gpt-5"\r\n',
    new Map([['model', '"o3"']])
  )
  expect(parseToml(updatedKey)).toEqual({ model: 'o3' })

  const insertedAboveTable = upsertPromotedSettingsInContent(
    '\uFEFF[features]\r\nshell_snapshot = true\r\n',
    new Map([['model', '"o3"']])
  )
  expect(parseToml(insertedAboveTable)).toEqual({
    model: 'o3',
    features: { shell_snapshot: true }
  })

  const updatedDotted = upsertPromotedSettingsInContent(
    '\uFEFFtui.theme = "light"\r\n',
    new Map([['tui.theme', '"dark"']])
  )
  expect(parseToml(updatedDotted)).toEqual({ tui: { theme: 'dark' } })

  const inlineTable = upsertPromotedSettingsInContent(
    '\uFEFFfeatures = { shell_snapshot = true }\r\n',
    new Map([['features.daemon_auto_start', 'false']])
  )
  expect(parseToml(inlineTable)).toEqual({ features: { shell_snapshot: true } })
})

it('does not append a colliding registration table after a BOM-led inline root table', () => {
  const systemConfig = '\uFEFFplugins = { demo = { enabled = true } }\r\n'
  const runtimeConfig = '[plugins.other]\r\nenabled = true\r\n'
  const promoted = applyCodexRegistrationPromotions(
    systemConfig,
    planCodexRegistrationPromotion(runtimeConfig, systemConfig, new Map())
  )

  expect(parseToml(promoted)).toEqual({ plugins: { demo: { enabled: true } } })
})
