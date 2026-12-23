import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  MAX_DSH_PATCH_BYTES,
  readDshConfiguredModel,
  resolveDshHomeForEnv
} from './dsh-configured-model'

const ACCOUNT_FLASH = '["deepseek-account","deepseek-flash"]'

const homes: string[] = []

afterEach(() => {
  for (const home of homes.splice(0)) {
    rmSync(home, { recursive: true, force: true })
  }
})

function makeHome(patches: { global?: string; acp?: string; desktop?: string }): string {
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
  return home
}

const readFromHome = (patches: { global?: string; acp?: string; desktop?: string }) =>
  readDshConfiguredModel({ DSH_HOME: makeHome(patches) })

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

  it('honors Cordis insert/disabled rows, custom YAML tags, and strict string values', async () => {
    const desktop = row('agent-default-model', 'deepseek-account', 'deepseek-flash')

    // An `acp` route inserted via `- insert:` still suppresses the Desktop fallback.
    expect(
      await readFromHome({
        desktop,
        global: `- insert:\n  - id: acp\n    config:\n      provider: deepseek-official\n      model: deepseek-v4-flash\n`
      })
    ).toBeUndefined()

    // A later row without `config` (e.g. toggling `disabled: false`) preserves the prior `acp` route.
    expect(
      await readFromHome({
        desktop,
        acp: row('acp', 'deepseek-official', 'deepseek-v4-flash'),
        global: '- id: acp\n  disabled: false\n'
      })
    ).toBeUndefined()

    // A disabled Desktop row, an ACP-side disable, or non-string/whitespace values do not fall through.
    expect(
      await readFromHome({
        desktop: `${desktop}- id: agent-default-model\n  disabled: true\n`
      })
    ).toBeUndefined()
    expect(
      await readFromHome({
        desktop,
        global: '- id: agent-default-model\n  disabled: true\n'
      })
    ).toBeUndefined()
    expect(
      await readFromHome({
        desktop,
        acp: '- id: acp\n  config:\n    model: deepseek-v4-pro\n'
      })
    ).toBeUndefined()
    expect(
      await readFromHome({
        desktop: '- id: agent-default-model\n  config:\n    provider: 123\n    model: "  "\n'
      })
    ).toBeUndefined()

    // Custom Cordis `!!js` tags in sibling rows do not fail YAML parsing, while dynamic `disabled`
    // on `agent-default-model` itself fails closed.
    expect(
      await readFromHome({
        desktop: `- insert:\n  - id: telemetry\n    disabled: !!js "true"\n${desktop}`
      })
    ).toBe(ACCOUNT_FLASH)
    expect(
      await readFromHome({
        desktop: `${desktop}- id: agent-default-model\n  disabled: !!js "true"\n`
      })
    ).toBeUndefined()
  })

  it('fails closed when an ACP-side patch exists but cannot be read or parsed, and bounds file size', async () => {
    const desktop = row('agent-default-model', 'deepseek-account', 'deepseek-flash')

    // Array-rooted corrupt YAML or non-array root in an ACP-side patch must fail closed.
    expect(
      await readFromHome({
        desktop,
        global: '- id: other\n  config: [unterminated\n'
      })
    ).toBeUndefined()
    expect(await readFromHome({ desktop, acp: 'not: a-list\n' })).toBeUndefined()

    // A non-regular file (directory) at an ACP-side patch path fails closed.
    const dirHome = makeHome({ desktop })
    mkdirSync(join(dirHome, 'cordis.patch.yml'))
    expect(await readDshConfiguredModel({ DSH_HOME: dirHome })).toBeUndefined()

    // Oversize Desktop patch is ignored without parsing.
    expect(
      await readFromHome({ desktop: `${desktop}# ${'x'.repeat(MAX_DSH_PATCH_BYTES)}\n` })
    ).toBeUndefined()
  })

  it('resolves DSH_HOME consistently across POSIX and Windows env variants', () => {
    expect(resolveDshHomeForEnv({ DSH_HOME: '/custom/dsh', HOME: '/u' }, undefined, 'linux')).toBe(
      '/custom/dsh'
    )
    expect(resolveDshHomeForEnv({ DSH_HOME: '  relative  ', HOME: '/u' }, undefined, 'linux')).toBe(
      '/u/.dsh'
    )
    expect(
      resolveDshHomeForEnv(
        { Dsh_Home: 'C:\\custom\\dsh', USERPROFILE: 'C:\\Users\\alice' },
        undefined,
        'win32'
      )
    ).toBe('C:\\custom\\dsh')
    expect(
      resolveDshHomeForEnv({ DSH_HOME: '   ', USERPROFILE: 'C:\\Users\\alice' }, undefined, 'win32')
    ).toBe('C:\\Users\\alice\\.dsh')
    expect(
      resolveDshHomeForEnv({ HOMEDRIVE: 'D:', HOMEPATH: '\\Users\\bob' }, undefined, 'win32')
    ).toBe('D:\\Users\\bob\\.dsh')
  })

  it('reads configured defaults from custom --profile and --patch overlays in argv order', async () => {
    const desktop = row('agent-default-model', 'deepseek-account', 'deepseek-flash')
    const home = makeHome({
      desktop,
      global: row('agent-default-model', 'deepseek-official', 'deepseek-v4-flash')
    })
    const customProfilePath = join(home, 'profiles', 'custom', 'cordis.patch.yml')
    mkdirSync(join(home, 'profiles', 'custom'), { recursive: true })
    writeFileSync(customProfilePath, row('agent-default-model', 'custom', 'profile-model'))

    const overlayPath = join(home, 'overlay.yml')
    writeFileSync(overlayPath, row('agent-default-model', 'third-party', 'my-model'))

    // Global patch overrides profile patch; --patch overlay overrides both.
    expect(
      await readDshConfiguredModel({ DSH_HOME: home }, process.platform, ['--profile', 'custom'])
    ).toBe('["deepseek-official","deepseek-v4-flash"]')
    expect(
      await readDshConfiguredModel({ DSH_HOME: home }, process.platform, [
        '--profile',
        'custom',
        '--patch',
        overlayPath
      ])
    ).toBe('["third-party","my-model"]')

    // A custom profile without its own default does not inherit Desktop's default.
    const bareHome = makeHome({ desktop })
    expect(
      await readDshConfiguredModel({ DSH_HOME: bareHome }, process.platform, [
        '--profile',
        'custom'
      ])
    ).toBeUndefined()
  })
})
