import { parse as parseToml } from 'smol-toml'
import { expect, it } from 'vitest'
import { removePromotedSettingsFromContent } from '../settings/codex-config-settings-removal'
import {
  upsertTableSettingsInContent,
  upsertTopLevelSettingsInContent
} from '../settings/codex-config-settings-upsert'
import { readMcpServerTomlOwnership } from './config-toml-mcp-servers'
import { readCodexRegistrationRootsDefinedOutsideTables } from './config-toml-plugin-registration-tables'
import { readPromotedSettingValuesFromContent } from './config-toml-promoted-setting-values'
import { definesCodexTuiBookkeepingOnlyAsTable } from './config-toml-runtime-owned-sections'
import { applyCodexSharedSqliteHome } from './config-toml-shared-sqlite-home'

it('keeps a BOM config valid TOML when adding the shared sqlite_home', () => {
  const applied = applyCodexSharedSqliteHome('\uFEFFmodel = "gpt-5"\r\n', '/shared/codex')

  expect(parseToml(applied)).toEqual({ sqlite_home: '/shared/codex', model: 'gpt-5' })
})

it('replaces and removes a first-line promoted setting after a leading BOM', () => {
  const updated = upsertTopLevelSettingsInContent(
    '\uFEFFmodel = "gpt-4o"\n',
    new Map([['model', '"gpt-5"']])
  )

  expect(updated).toBe('\uFEFFmodel = "gpt-5"\n')
  expect(parseToml(updated)).toEqual({ model: 'gpt-5' })
  expect(readPromotedSettingValuesFromContent('\uFEFFmodel = "gpt-4o"\n').get('model')?.raw).toBe(
    '"gpt-4o"'
  )
  expect(
    removePromotedSettingsFromContent(
      '\uFEFFmodel = "gpt-4o"\nsandbox_mode = "read-only"\n',
      new Set(['model'])
    )
  ).toBe('\uFEFFsandbox_mode = "read-only"\n')
})

it('recognizes a first-line dotted or inline table after a leading BOM when upserting settings', () => {
  const dotted = upsertTableSettingsInContent(
    '\uFEFFfeatures.daemon_auto_start = true\n',
    'features',
    new Map([['daemon_auto_start', 'false']])
  )
  const inline = upsertTableSettingsInContent(
    '\uFEFFfeatures = { daemon_auto_start = true }\n',
    'features',
    new Map([['daemon_auto_start', 'false']])
  )

  expect(dotted).toBe('\uFEFFfeatures.daemon_auto_start = false\n')
  expect(parseToml(dotted)).toEqual({ features: { daemon_auto_start: false } })
  expect(inline).toBe('\uFEFFfeatures = { daemon_auto_start = true }\n')
  expect(parseToml(inline)).toEqual({ features: { daemon_auto_start: true } })
})

it('recognizes first-line MCP, registration, and TUI keys after a leading BOM', () => {
  expect(
    readMcpServerTomlOwnership('\uFEFFmcp_servers = { foo = { url = "https://example.com" } }\n')
      .ownsRoot
  ).toBe(true)
  const dottedMcp = readMcpServerTomlOwnership('\uFEFFmcp_servers.foo.command = "npx"\n')
  expect(dottedMcp.names.has('foo')).toBe(true)
  expect(dottedMcp.commandNames.has('foo')).toBe(true)
  expect(
    readCodexRegistrationRootsDefinedOutsideTables('\uFEFFplugins = { foo = { enabled = true } }\n')
  ).toEqual(new Set(['plugins']))
  expect(definesCodexTuiBookkeepingOnlyAsTable('\uFEFFtui.model_availability_nux = {}\n')).toBe(
    false
  )
})
