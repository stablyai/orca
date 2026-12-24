import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { WslResult } from '../../wsl/execution/wsl-runner'
import { discoverSkillsInWsl } from './skill-discovery-wsl'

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

const discover = () =>
  discoverSkillsInWsl({
    distro: 'Ubuntu',
    homeDir: '/home/dev',
    cwd: '/home/dev/repo',
    sourceKinds: ['plugin']
  })

function scanResult(script: string): Partial<WslResult> {
  const fields = ['renamed', 'plain'].flatMap((name) => {
    const index = script
      .split('\n')
      .find((line) => line.startsWith('scan_root ') && line.includes(`${CACHE}/${name}/skills`))
      ?.split(' ')[1]
    const path = `${CACHE}/${name}/skills/example/SKILL.md`
    return [
      'R',
      String(index),
      '1',
      'S',
      String(index),
      path,
      path,
      '1',
      Buffer.from('body').toString('base64')
    ]
  })
  return { code: 0, stdout: `${fields.join('\0')}\0`, stderr: '', timedOut: false }
}

describe('WSL Claude plugin discovery', () => {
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

  it('scans while manifest names are pending and applies them before projection', async () => {
    const scanStarted = Promise.withResolvers<void>()
    const manifestsStarted = Promise.withResolvers<void>()
    runWslProcess.mockImplementation(async ({ script }: { script: string }) => {
      if (script.includes('scan_root')) {
        scanStarted.resolve()
        await manifestsStarted.promise
        return scanResult(script)
      }
      manifestsStarted.resolve()
      await scanStarted.promise
      const manifest = script.includes(`${CACHE}/renamed/.claude-plugin/plugin.json`)
      return metadataResult([manifest ? '{"name":"manifest-name"}' : null, '{invalid'])
    })
    const result = await discover()
    expect(result.skills.map((skill) => skill.pluginName).sort()).toEqual([
      'manifest-name',
      'plain'
    ])
  })

  it('keeps scanned plugins when the manifest batch times out', async () => {
    runWslProcess.mockImplementation(async ({ script }: { script: string }) =>
      script.includes('scan_root')
        ? scanResult(script)
        : { code: 1, stdout: '', stderr: '', timedOut: true }
    )
    const result = await discover()
    expect(result.skills.map((skill) => skill.pluginName).sort()).toEqual(['plain', 'renamed'])
  })
})
