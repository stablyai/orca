import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { applyConfigModelEfforts } from '../../acp/discovery/acp-model-discovery-policy'
import { readOpenCodeConfigModelEfforts } from './opencode-config-model-efforts'

const vals = (choices?: readonly { value: string }[]) => choices?.map((c) => c.value).join(',')
const glmCfg = (effort: string[]) =>
  `{"providers":{"routerai":{"models":{"z-ai/glm":{"capabilities":{"reasoning":{"supported":true,"effort":${JSON.stringify(effort)}}}}}}}}`

describe('readOpenCodeConfigModelEfforts', () => {
  it('merges 1.x variants and 2.x capabilities.reasoning in upstream precedence order and handles BOM/bad files', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-opencode-efforts-'))
    try {
      const [home, workspace, configDir, explicit] = [
        join(root, 'home'),
        join(root, 'work', 'repo'),
        join(root, 'override-dir'),
        join(root, 'explicit.jsonc')
      ]
      for (const dir of [
        join(home, '.config', 'opencode'),
        join(home, '.opencode'),
        workspace,
        configDir
      ]) {
        await mkdir(dir, { recursive: true })
      }
      await Promise.all([
        writeFile(
          join(home, '.config', 'opencode', 'opencode.jsonc'),
          '\uFEFF{\n  // Global: custom 1.x, proxied built-in overlay (must stay unknown), custom 2.x\n' +
            '  "provider":{"example":{"npm":"@ai-sdk/openai-compatible","models":{"model-a":{"variants":{"low":{},"medium":{},"high":{},}}}},"anthropic":{"options":{"baseURL":"https://proxy.example"},"models":{"claude-sonnet":{"variants":{"max":{}}}}}},\n' +
            '  "providers":{"routerai":{"package":"@opencode/ai/providers/openai-compatible","models":{"deepseek/v4":{"capabilities":{"reasoning":{"supported":true,"toggle":true,"effort":["low","high","max"]}},"variants":[{"id":"turbo"}]},"z-ai/glm":{"capabilities":{"reasoning":{"supported":true,"effort":["low"]}}},"no-think":{"capabilities":{"reasoning":{"supported":false}}},"bare":{"capabilities":{"reasoning":{"supported":true}}}}}}\n}'
        ),
        writeFile(explicit, glmCfg(['medium'])),
        writeFile(join(home, '.opencode', 'opencode.json'), glmCfg(['home-only'])),
        writeFile(
          join(home, '.opencode', 'opencode.jsonc'),
          `${'{"a":'.repeat(100)}1${'}'.repeat(100)}`
        ),
        writeFile(
          join(workspace, 'opencode.json'),
          '{"provider":{"example":{"models":{"model-a":{"variants":{"medium":{"disabled":true}}}}}},"providers":{"routerai":{"models":{"z-ai/glm":{"capabilities":{"reasoning":{"supported":true,"effort":["low","high"]}}},"no-think":{"capabilities":{"reasoning":{"supported":false}}}}}}}'
        ),
        writeFile(join(configDir, 'opencode.json'), glmCfg(['low', 'max']))
      ])
      const env = {
        XDG_CONFIG_HOME: join(home, '.config'),
        OPENCODE_CONFIG_DIR: configDir,
        OPENCODE_CONFIG: explicit,
        OPENCODE_CONFIG_CONTENT:
          '{"providers":{"inline":{"models":{"m-1":{"capabilities":{"reasoning":{"supported":true,"effort":["xhigh"]}}}}}}}'
      }
      const efforts = await readOpenCodeConfigModelEfforts({
        env,
        homePath: home,
        directory: workspace
      })
      const preRead = new Map<string, Buffer>(
        await Promise.all(
          [
            join(home, '.config', 'opencode', 'opencode.jsonc'),
            explicit,
            join(home, '.opencode', 'opencode.json'),
            join(home, '.opencode', 'opencode.jsonc'),
            join(workspace, 'opencode.json'),
            join(configDir, 'opencode.json')
          ].map(async (file) => [file, await readFile(file)] as const)
        )
      )
      await rm(root, { recursive: true, force: true })
      expect(
        await readOpenCodeConfigModelEfforts({
          env,
          homePath: home,
          directory: workspace,
          configFiles: preRead
        })
      ).toEqual(efforts)
      expect(vals(efforts.get('example/model-a'))).toBe('low,high,default')
      expect(efforts.has('anthropic/claude-sonnet')).toBe(false)
      expect(vals(efforts.get('routerai/deepseek/v4'))).toBe('none,low,high,max,turbo,default')
      expect(vals(efforts.get('routerai/z-ai/glm'))).toBe('low,max,default')
      expect(efforts.get('routerai/no-think')).toEqual([])
      expect(efforts.has('routerai/bare')).toBe(false)
      expect(vals(efforts.get('inline/m-1'))).toBe('xhigh,default')

      const row = (id: string, list: string[], unknown?: false) => ({
        id,
        label: id,
        isDefault: false,
        efforts: list.map((value) => ({ value, label: value })),
        ...(unknown === false ? { effortsKnown: false as const } : {})
      })
      const merged = applyConfigModelEfforts(
        [
          row('routerai/deepseek/v4', ['max']),
          row('routerai/z-ai/glm', [], false),
          row('google/gemini', [], false)
        ],
        efforts,
        'unknown-only'
      )
      expect([
        vals(merged[0].efforts),
        merged[1].effortsKnown,
        vals(merged[1].efforts),
        merged[2].effortsKnown
      ]).toEqual(['max', undefined, 'low,max,default', false])
      const v1 = applyConfigModelEfforts(
        [row('routerai/deepseek/v4', ['max']), row('routerai/z-ai/glm', [])],
        efforts,
        'unknown-or-empty'
      )
      expect([vals(v1[0].efforts), vals(v1[1].efforts)]).toEqual(['max', 'low,max,default'])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
