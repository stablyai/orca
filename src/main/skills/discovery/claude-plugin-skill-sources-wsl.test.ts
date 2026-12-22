import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { WslResult } from '../../wsl/execution/wsl-runner'
import { discoverClaudePluginSkillSourcesInWsl } from './claude-plugin-skill-sources-wsl'

const { runWslProcess } = vi.hoisted(() => ({ runWslProcess: vi.fn() }))
vi.mock('../../wsl/execution/wsl-runner', () => ({ runWslProcess }))

const CACHE = '/home/dev/.claude/plugins/cache'

function metadataResult(files: readonly (string | null)[]): Partial<WslResult> {
  const fields = files.flatMap((text, index) => [
    'F',
    String(index),
    text === null ? '0' : '1',
    text === null ? '' : Buffer.from(text).toString('base64')
  ])
  return { code: 0, stdout: `${fields.join('\0')}\0`, stderr: '', timedOut: false }
}

const pluginNames = async (): Promise<(string | undefined)[]> =>
  (
    await discoverClaudePluginSkillSourcesInWsl({
      distro: 'Ubuntu',
      homeDir: '/home/dev',
      cwd: '/home/dev/repo'
    })
  ).map((root) => root.pluginName)

describe('discoverClaudePluginSkillSourcesInWsl', () => {
  beforeEach(() => {
    runWslProcess.mockReset().mockResolvedValueOnce(
      metadataResult([
        JSON.stringify({
          plugins: {
            'renamed@market': [{ scope: 'user', installPath: `${CACHE}/renamed` }],
            'plain@market': [{ scope: 'user', installPath: `${CACHE}/plain` }]
          }
        }),
        JSON.stringify({ enabledPlugins: { 'renamed@market': true, 'plain@market': true } }),
        null,
        null
      ])
    )
  })

  it('names plugins by their manifest, or by plugin id without one', async () => {
    runWslProcess.mockImplementationOnce(async ({ script }: { script: string }) =>
      metadataResult([
        script.includes(`${CACHE}/renamed/.claude-plugin/plugin.json`)
          ? '{"name":"manifest-name"}'
          : null,
        null
      ])
    )
    expect(await pluginNames()).toEqual(['manifest-name', 'plain'])
  })

  it('keeps the plugins when their manifests cannot be read', async () => {
    runWslProcess.mockResolvedValueOnce({ code: 1, stdout: '', stderr: '', timedOut: true })
    expect(await pluginNames()).toEqual(['renamed', 'plain'])
  })
})
