import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { acpConfiguredSelection } from '../acp/options/acp-new-session-model'
import { AcpStructuredOptions } from '../acp/options/acp-structured-options'
import { DSH_ACP_DIALECT } from '../acp/acp-dialects/dsh-dialect'
import { readDshConfiguredModel } from './dsh-configured-model'

const ACCOUNT_FLASH = '["deepseek-account","deepseek-flash"]'

const homes: string[] = []

afterEach(() => {
  for (const home of homes.splice(0)) {
    rmSync(home, { recursive: true, force: true })
  }
})

function readFromHome(patches: { global?: string; acp?: string; desktop?: string }) {
  const home = mkdtempSync(join(tmpdir(), 'orca-dsh-home-'))
  homes.push(home)
  for (const [relative, text] of [
    ['cordis.patch.yml', patches.global],
    [join('profiles', 'acp', 'cordis.patch.yml'), patches.acp],
    [join('profiles', 'desktop', 'cordis.patch.yml'), patches.desktop]
  ] as const) {
    if (text !== undefined) {
      mkdirSync(join(home, relative, '..'), { recursive: true })
      writeFileSync(join(home, relative), text)
    }
  }
  return readDshConfiguredModel({ DSH_HOME: home })
}

const row = (id: string, provider: string, model: string) =>
  `- id: ${id}\n  config:\n    provider: ${provider}\n    model: ${model}\n`

describe('the model a new DSH chat starts on', () => {
  it('uses the Desktop default unless the acp profile names its own default or route', async () => {
    const desktop = row('agent-default-model', 'deepseek-account', 'deepseek-flash')

    expect(await readFromHome({ desktop })).toBe(ACCOUNT_FLASH)
    expect(
      await readFromHome({
        desktop,
        acp: row('agent-default-model', 'deepseek-account', 'deepseek-v4-pro')
      })
    ).toBe('["deepseek-account","deepseek-v4-pro"]')
    // DSH applies the home patch after the profile patch, so the home default wins.
    expect(
      await readFromHome({
        acp: row('agent-default-model', 'deepseek-official', 'deepseek-v4-flash'),
        global: row('agent-default-model', 'deepseek-account', 'deepseek-flash')
      })
    ).toBe(ACCOUNT_FLASH)
    expect(
      await readFromHome({ desktop, global: row('acp', 'deepseek-official', 'deepseek-v4-flash') })
    ).toBeUndefined()
  })

  it('selects a listed DSH model although the session reports no availableModels', () => {
    // `dsh` 0.2.2-rc.5's `session/new` lists models only through config options.
    const options = new AcpStructuredOptions(DSH_ACP_DIALECT)
    options.adoptSession(
      {
        configOptions: [
          {
            id: 'model',
            category: 'model',
            name: 'Model',
            type: 'select',
            currentValue: '["deepseek-official","deepseek-v4-flash"]',
            options: [
              { value: '["deepseek-official","deepseek-v4-flash"]', name: 'deepseek-v4-flash' },
              { value: ACCOUNT_FLASH, name: 'DeepSeek-V4.1-Flash' }
            ]
          }
        ]
      },
      'new'
    )

    expect(
      acpConfiguredSelection(DSH_ACP_DIALECT, ACCOUNT_FLASH, undefined, options.read().models)
    ).toEqual({ model: ACCOUNT_FLASH })
  })
})
