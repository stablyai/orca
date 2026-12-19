import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  readGajaeCodeConfiguredModel,
  resolveGajaeCodeHomeForEnv
} from './gajae-code-configured-model'
import { GAJAE_CODE_LAUNCH_SPEC } from './gajae-code-acp-launch-spec'

const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function home(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'gajae-code-home-'))
  tempDirs.push(dir)
  return dir
}

describe('resolveGajaeCodeHomeForEnv', () => {
  it('uses the account home by default', () => {
    expect(resolveGajaeCodeHomeForEnv({}, '/Users/dev', 'darwin')).toBe('/Users/dev/.gjc/agent')
  })

  it('requires an absolute account override and keeps the config root under home', () => {
    expect(
      resolveGajaeCodeHomeForEnv({ GJC_CODING_AGENT_DIR: '/tmp/gjc home' }, '/Users/dev', 'darwin')
    ).toBe('/tmp/gjc home')
    expect(
      resolveGajaeCodeHomeForEnv({ GJC_CODING_AGENT_DIR: '../relative' }, '/Users/dev', 'darwin')
    ).toBe('/Users/dev/.gjc/agent')
    expect(
      resolveGajaeCodeHomeForEnv({ GJC_CONFIG_DIR: '.gjc-nightly' }, '/Users/dev', 'darwin')
    ).toBe('/Users/dev/.gjc-nightly/agent')
    expect(
      resolveGajaeCodeHomeForEnv({ GJC_CONFIG_DIR: '../escape' }, '/Users/dev', 'darwin')
    ).toBe('/Users/dev/.gjc/agent')
    expect(resolveGajaeCodeHomeForEnv({}, 'C:\\Users\\dev', 'win32')).toBe(
      'C:\\Users\\dev\\.gjc\\agent'
    )
  })
})

describe('readGajaeCodeConfiguredModel', () => {
  it('reads modelRoles.default from config.yml and strips the thinking suffix', async () => {
    const dir = await home()
    await mkdir(join(dir, '.gjc', 'agent'), { recursive: true })
    await writeFile(
      join(dir, '.gjc', 'agent', 'config.yml'),
      'modelRoles:\n  default: anthropic/claude-sonnet-4-5:high\n'
    )
    await expect(readGajaeCodeConfiguredModel({}, dir)).resolves.toBe('anthropic/claude-sonnet-4-5')
  })

  it('prefers models.yml modelBindings over the config.yml role', async () => {
    const dir = await home()
    await mkdir(join(dir, '.gjc', 'agent'), { recursive: true })
    await writeFile(
      join(dir, '.gjc', 'agent', 'config.yml'),
      'modelRoles:\n  default: fake/fake-model-1:low\n'
    )
    await writeFile(
      join(dir, '.gjc', 'agent', 'models.yml'),
      'modelBindings:\n  modelRoles:\n    default: fake/fake-model-2:high\n'
    )
    await expect(readGajaeCodeConfiguredModel({}, dir)).resolves.toBe('fake/fake-model-2')
  })

  it('resolves the persisted profile role before model bindings and roles', async () => {
    const dir = await home()
    const env = { GJC_CODING_AGENT_DIR: dir }
    await writeFile(
      join(dir, 'config.yml'),
      'modelProfile:\n  default: custom\nmodelRoles:\n  default: fake/global\n'
    )
    await writeFile(
      join(dir, 'models.yml'),
      'profiles:\n  custom:\n    model_mapping:\n      default: [fake/profile:high, fake/fallback]\nmodelBindings:\n  modelRoles:\n    default: fake/binding\n'
    )
    await expect(readGajaeCodeConfiguredModel(env, dir)).resolves.toBe('fake/profile')
    await expect(GAJAE_CODE_LAUNCH_SPEC.configuredModel?.(env)).resolves.toBeUndefined()
    await writeFile(join(dir, 'config.yml'), 'modelProfile:\n  default: codex-medium\n')
    await expect(readGajaeCodeConfiguredModel(env, dir)).resolves.toBe('gajae-code/codex-medium')
  })

  it('reads the first selector of a modelBindings fallback chain', async () => {
    const dir = await home()
    await mkdir(join(dir, '.gjc', 'agent'), { recursive: true })
    await writeFile(
      join(dir, '.gjc', 'agent', 'models.yml'),
      'modelBindings:\n  modelRoles:\n    default:\n      - fake/fake-model-2:high\n      - fake/fake-model-3:low\n'
    )
    await expect(readGajaeCodeConfiguredModel({}, dir)).resolves.toBe('fake/fake-model-2')
  })

  it('falls back to config.yml when models.yml has no default binding', async () => {
    const dir = await home()
    await mkdir(join(dir, '.gjc', 'agent'), { recursive: true })
    await writeFile(
      join(dir, '.gjc', 'agent', 'config.yml'),
      'modelRoles:\n  default: fake/fake-model-1:low\n'
    )
    await writeFile(
      join(dir, '.gjc', 'agent', 'models.yml'),
      'modelBindings:\n  modelRoles:\n    smol: fake/fake-model-2:high\n'
    )
    await expect(readGajaeCodeConfiguredModel({}, dir)).resolves.toBe('fake/fake-model-1')
  })

  it('honors the account directory override', async () => {
    const dir = await home()
    const override = join(dir, 'elsewhere')
    await mkdir(override, { recursive: true })
    await writeFile(join(override, 'config.yml'), 'modelRoles:\n  default: openai/gpt-5\n')
    await expect(
      readGajaeCodeConfiguredModel({ GJC_CODING_AGENT_DIR: override }, dir)
    ).resolves.toBe('openai/gpt-5')
  })

  it('preserves a model ID containing a colon when stripping its thinking suffix', async () => {
    const dir = await home()
    await mkdir(join(dir, '.gjc', 'agent'), { recursive: true })
    await writeFile(
      join(dir, '.gjc', 'agent', 'config.yml'),
      'modelRoles:\n  default: ollama/llama3.2:latest:high\n'
    )
    await expect(readGajaeCodeConfiguredModel({}, dir)).resolves.toBe('ollama/llama3.2:latest')
  })

  it('returns undefined for missing, malformed or unrelated configs', async () => {
    const dir = await home()
    await expect(readGajaeCodeConfiguredModel({}, dir)).resolves.toBeUndefined()
    await mkdir(join(dir, '.gjc', 'agent'), { recursive: true })
    await writeFile(join(dir, '.gjc', 'agent', 'config.yml'), 'modelRoles: [broken')
    await expect(readGajaeCodeConfiguredModel({}, dir)).resolves.toBeUndefined()
    await writeFile(join(dir, '.gjc', 'agent', 'config.yml'), 'theme: dark\n')
    await expect(readGajaeCodeConfiguredModel({}, dir)).resolves.toBeUndefined()
    await writeFile(join(dir, '.gjc', 'agent', 'config.yml'), 'modelRoles:\n  default: 42\n')
    await expect(readGajaeCodeConfiguredModel({}, dir)).resolves.toBeUndefined()
  })
})
