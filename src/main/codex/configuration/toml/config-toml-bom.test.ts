import { parse as parseToml } from 'smol-toml'
import { describe, expect, it } from 'vitest'
import { codexModelProviderSkipsOpenAiAuth } from '../../structured/launch/codex-model-provider-config'
import {
  applyCodexSharedSqliteHome,
  hasCodexSqliteHomeConfig,
  readCodexConfiguredSqliteHome,
  readCodexSharedSqliteHome,
  stripCodexSharedSqliteHome
} from './config-toml-shared-sqlite-home'
import { readCodexTopLevelString } from './config-toml-top-level-string'

describe('Codex config.toml UTF-8 BOM handling', () => {
  it('keeps a leading BOM at byte 0 when applying and stripping shared sqlite_home', () => {
    const initial = '\uFEFFmodel = "gpt-5"\r\n'
    const applied = applyCodexSharedSqliteHome(initial, '/shared/codex')

    expect(applied.startsWith('\uFEFFsqlite_home = "/shared/codex" ')).toBe(true)
    expect(applied.indexOf('\uFEFF', 1)).toBe(-1)
    expect(parseToml(applied)).toEqual({
      sqlite_home: '/shared/codex',
      model: 'gpt-5'
    })
    expect(readCodexSharedSqliteHome(applied)).toBe('/shared/codex')
    expect(applyCodexSharedSqliteHome(applied, '/shared/codex')).toBe(applied)
    expect(stripCodexSharedSqliteHome(applied)).toBe(initial)
  })

  it('reads quoted top-level sqlite_home after a leading BOM without overwriting it', () => {
    const config = '\uFEFF"sqlite_home" = "/custom/sqlite"\nmodel = "gpt-5"\n'

    expect(hasCodexSqliteHomeConfig(config)).toBe(true)
    expect(readCodexConfiguredSqliteHome(config)).toBe('/custom/sqlite')
    expect(applyCodexSharedSqliteHome(config, '/shared/codex')).toBe(config)
  })

  it('reads first-line top-level string keys after a leading BOM', () => {
    const bareProvider = '\uFEFFmodel_provider = "ollama"\n'
    const quotedCatalog = '\uFEFF"model_catalog_json" = "catalog.json"\n'

    expect(readCodexTopLevelString(bareProvider, 'model_provider')).toBe('ollama')
    expect(codexModelProviderSkipsOpenAiAuth(bareProvider)).toBe(true)
    expect(readCodexTopLevelString(quotedCatalog, 'model_catalog_json')).toBe('catalog.json')
  })
})
