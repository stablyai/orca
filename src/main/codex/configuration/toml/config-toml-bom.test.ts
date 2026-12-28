import { parse as parseToml } from 'smol-toml'
import { expect, it } from 'vitest'
import { applyCodexSharedSqliteHome } from './config-toml-shared-sqlite-home'

it('keeps a BOM config valid TOML when adding the shared sqlite_home', () => {
  const applied = applyCodexSharedSqliteHome('\uFEFFmodel = "gpt-5"\r\n', '/shared/codex')

  expect(parseToml(applied)).toEqual({ sqlite_home: '/shared/codex', model: 'gpt-5' })
})
