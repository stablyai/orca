import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readConfiguredModels } from './configured-models'

let home: string | null = null

afterEach(async () => {
  if (home) {
    await rm(home, { recursive: true, force: true })
  }
})

describe('readConfiguredModels', () => {
  it('returns only each CLI model name, never other config values', async () => {
    home = await mkdtemp(join(tmpdir(), 'quibo-models-'))
    const files = {
      '.claude/settings.json': '{"model":"opus","env":{"ANTHROPIC_API_KEY":"fixture-secret"}}',
      '.codex/config.toml': 'model = "gpt-x"\n[profiles.other]\nmodel = "ignored"\n',
      '.cursor/cli-config.json': '{"model":{"modelId":"m-1","displayName":"Model One"}}',
      '.grok/config.toml': '[models]\ndefault = "grok-x"\n'
    }
    for (const [path, content] of Object.entries(files)) {
      await mkdir(join(home, path, '..'), { recursive: true })
      await writeFile(join(home, path), content)
    }

    expect(await readConfiguredModels({}, home)).toEqual({
      claude: 'opus',
      codex: 'gpt-x',
      cursor: 'Model One',
      grok: 'grok-x'
    })
  })
})
