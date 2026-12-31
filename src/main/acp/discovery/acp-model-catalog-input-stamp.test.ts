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
      name: 'dsh',
      agent: 'dsh',
      env: (): Record<string, string> => ({ HOME: home, DSH_HOME: join(home, '.dsh') }),
      files: () => [
        join(home, '.env'),
        ...['.env', 'settings.yaml'].map((name) => join(home, '.dsh', name))
      ]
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

  it('stamps identical opencode2 config content the same across workspace paths', async () => {
    const spec = acpLaunchSpecFor('opencode2')
    if (!spec) {
      throw new Error('no opencode2 spec')
    }
    const workspaceA = join(home, 'workspace-a')
    const workspaceB = join(home, 'workspace-b')
    const configA = join(workspaceA, 'opencode.json')
    const configB = join(workspaceB, 'opencode.json')
    await mkdir(workspaceA, { recursive: true })
    await mkdir(workspaceB, { recursive: true })
    await writeFile(configA, '{"model":"same"}\n')
    await writeFile(configB, '{"model":"same"}\n')
    const stamp = (workspace: string) =>
      acpModelCatalogInputStamp(spec, {
        command: join(home, 'missing-cli'),
        prefixArgs: [],
        env: { HOME: home },
        homePath: home,
        workspace
      })

    const sameA = await stamp(workspaceA)
    const sameB = await stamp(workspaceB)
    expect(sameB).toBe(sameA)

    await writeFile(configA, '{"model":"changed"}\n')
    expect(await stamp(workspaceA)).not.toBe(sameA)
    expect(await stamp(workspaceB)).toBe(sameB)

    await writeFile(configA, '{"model":"same"}\n')
    await rm(configA)
    await rm(configB)
    const emptyA = await stamp(workspaceA)
    expect(await stamp(workspaceB)).toBe(emptyA)
    expect(emptyA).not.toBe(sameA)

    await writeFile(configB, '{"model":"same"}\n')
    expect(await stamp(workspaceB)).not.toBe(emptyA)
  })
})
