import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { acpLaunchSpecFor } from '../launch/acp-launch-registry'
import { acpModelCatalogInputStamp } from './acp-model-catalog-input-stamp'

describe('ACP model catalog stamp follows the files an agent lists models from', () => {
  let home: string

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'orca-acp-catalog-stamp-'))
  })

  afterEach(async () => {
    await rm(home, { recursive: true, force: true })
  })

  // Env as the account binding hands it to a listing: the agent's home variable is always set.
  const cases = [
    {
      name: 'omp',
      agent: 'omp',
      env: (): Record<string, string> => ({
        HOME: home,
        PI_CODING_AGENT_DIR: join(home, '.omp', 'agent')
      }),
      files: () =>
        ['models.yml', 'models.yaml', 'config.yml', 'config.yaml'].map((name) =>
          join(home, '.omp', 'agent', name)
        )
    },
    {
      name: 'kilo',
      agent: 'kilo',
      env: (): Record<string, string> => ({
        HOME: home,
        USERPROFILE: home,
        XDG_DATA_HOME: join(home, '.local', 'share')
      }),
      files: () => [
        ...['config.json', 'kilo.json', 'kilo.jsonc', 'opencode.json', 'opencode.jsonc'].map(
          (name) => join(home, '.config', 'kilo', name)
        ),
        join(home, '.kilo', 'kilo.json'),
        join(home, '.kilocode', 'opencode.jsonc')
      ]
    },
    {
      name: 'kilo with its config overrides',
      agent: 'kilo',
      env: (): Record<string, string> => ({
        HOME: home,
        USERPROFILE: home,
        XDG_CONFIG_HOME: join(home, 'xdg'),
        KILO_CONFIG_DIR: join(home, 'kilo-dir'),
        // Relative to the folder the listing runs in.
        KILO_CONFIG: 'custom.json'
      }),
      files: () => [
        join(home, 'xdg', 'kilo', 'kilo.json'),
        join(home, 'kilo-dir', 'kilo.jsonc'),
        join(home, 'project', 'custom.json')
      ]
    },
    {
      name: 'mimo-code',
      agent: 'mimo-code',
      env: (): Record<string, string> => ({
        HOME: home,
        USERPROFILE: home,
        XDG_CONFIG_HOME: join(home, 'xdg'),
        MIMOCODE_CONFIG_DIR: join(home, 'mimo-dir'),
        MIMOCODE_CONFIG: 'custom.json'
      }),
      files: () => [
        ...['config.json', 'mimocode.jsonc'].map((name) => join(home, 'xdg', 'mimocode', name)),
        join(home, 'mimo-dir', 'mimocode.json'),
        join(home, 'project', 'custom.json'),
        join(home, '.mimocode', 'mimocode.json')
      ]
    },
    {
      name: 'mimo-code with MIMOCODE_HOME',
      agent: 'mimo-code',
      env: (): Record<string, string> => ({
        HOME: home,
        USERPROFILE: home,
        MIMOCODE_HOME: join(home, 'mimo-home')
      }),
      files: () =>
        ['config.json', 'mimocode.json'].map((name) => join(home, 'mimo-home', 'config', name))
    },
    {
      name: 'hermes',
      agent: 'hermes',
      env: (): Record<string, string> => ({
        HOME: home,
        HERMES_HOME: join(home, '.hermes', 'profiles', 'work')
      }),
      files: () =>
        ['config.yaml', '.env'].map((name) => join(home, '.hermes', 'profiles', 'work', name))
    },
    {
      name: 'kimi',
      agent: 'kimi',
      env: (): Record<string, string> => ({ HOME: home, KIMI_CODE_HOME: join(home, '.kimi-code') }),
      files: () => [join(home, '.kimi-code', 'config.toml')]
    },
    {
      name: 'goose',
      agent: 'goose',
      env: (): Record<string, string> => ({ HOME: home, USERPROFILE: home }),
      files: () =>
        ['config.yaml', 'secrets.yaml'].map((name) =>
          process.platform === 'win32'
            ? join(home, 'AppData', 'Roaming', 'Block', 'goose', 'config', name)
            : join(home, '.config', 'goose', name)
        )
    },
    {
      name: 'goose with GOOSE_PATH_ROOT',
      agent: 'goose',
      env: (): Record<string, string> => ({
        HOME: home,
        USERPROFILE: home,
        GOOSE_PATH_ROOT: join(home, 'goose-root')
      }),
      files: () =>
        ['config.yaml', 'secrets.yaml'].map((name) => join(home, 'goose-root', 'config', name))
    },
    {
      name: 'dsh',
      agent: 'dsh',
      env: (): Record<string, string> => ({ HOME: home, DSH_HOME: join(home, '.dsh') }),
      files: () => [
        join(home, '.env'),
        ...['.env', 'settings.yaml'].map((name) => join(home, '.dsh', name))
      ]
    },
    {
      name: 'gemini',
      agent: 'gemini',
      env: (): Record<string, string> => ({ HOME: home, USERPROFILE: home }),
      files: () => ['settings.json', '.env'].map((name) => join(home, '.gemini', name))
    },
    {
      name: 'gemini with GEMINI_CLI_HOME',
      agent: 'gemini',
      env: (): Record<string, string> => ({
        HOME: home,
        USERPROFILE: home,
        GEMINI_CLI_HOME: join(home, 'gemini-home')
      }),
      files: () =>
        ['settings.json', '.env'].map((name) => join(home, 'gemini-home', '.gemini', name))
    }
  ]

  it.each(cases)('$name', async ({ agent, env, files }) => {
    const spec = acpLaunchSpecFor(agent)
    if (!spec) {
      throw new Error(`no ${agent} spec`)
    }
    const stamp = () =>
      acpModelCatalogInputStamp(spec, {
        command: join(home, 'missing-cli'),
        prefixArgs: [],
        env: env(),
        homePath: home,
        workspace: join(home, 'project')
      })
    for (const file of files()) {
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, 'first\n')
      const before = await stamp()
      await writeFile(file, 'second\n')
      expect(await stamp(), file).not.toBe(before)
      // An identical rewrite, as an agent's own startup may do, keeps the listing.
      const settled = await stamp()
      await writeFile(file, 'second\n')
      expect(await stamp(), file).toBe(settled)
    }
  })
})
