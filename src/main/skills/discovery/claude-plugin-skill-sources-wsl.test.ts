import { beforeEach, describe, expect, it, vi } from 'vitest'

const runWslProcessMock = vi.fn()

vi.mock('../../wsl/execution/wsl-runner', () => ({
  runWslProcess: (...args: unknown[]) => runWslProcessMock(...args)
}))

const { discoverClaudePluginSkillSourcesInWsl } = await import('./claude-plugin-skill-sources-wsl')

function encodeMetadataRecords(contents: readonly (string | null)[]): string {
  return contents
    .map((content, index) =>
      content === null
        ? `F\0${index}\00\0\0`
        : `F\0${index}\01\0${Buffer.from(content, 'utf8').toString('base64')}\0`
    )
    .join('')
}

function wslOk(stdout: string) {
  return { code: 0, stdout, stderr: '', timedOut: false }
}

describe('discoverClaudePluginSkillSourcesInWsl', () => {
  beforeEach(() => {
    runWslProcessMock.mockReset()
  })

  it('applies .claude-plugin/plugin.json manifest names to discovered WSL plugin roots', async () => {
    const installedPlugins = JSON.stringify({
      plugins: {
        'pstack@cursor-plugins': [
          { scope: 'user', installPath: '/home/dev/.claude/plugins/cache/pstack/1.0.0' }
        ],
        'fallback@cursor-plugins': [
          { scope: 'user', installPath: '/home/dev/.claude/plugins/cache/fallback/1.0.0' }
        ]
      }
    })
    const userSettings = JSON.stringify({
      enabledPlugins: {
        'pstack@cursor-plugins': true,
        'fallback@cursor-plugins': true
      }
    })

    runWslProcessMock
      .mockResolvedValueOnce(
        wslOk(encodeMetadataRecords([installedPlugins, userSettings, null, null]))
      )
      .mockResolvedValueOnce(
        wslOk(encodeMetadataRecords([JSON.stringify({ name: 'pstack-manifest' }), null]))
      )

    const roots = await discoverClaudePluginSkillSourcesInWsl({
      distro: 'Ubuntu',
      homeDir: '/home/dev',
      cwd: '/home/dev/repo'
    })

    expect(runWslProcessMock).toHaveBeenCalledTimes(2)
    expect(runWslProcessMock.mock.calls[1]?.[0]?.script).toContain(
      '/home/dev/.claude/plugins/cache/pstack/1.0.0/.claude-plugin/plugin.json'
    )
    expect(roots.map((root) => ({ path: root.path, pluginName: root.pluginName }))).toEqual([
      {
        path: '/home/dev/.claude/plugins/cache/pstack/1.0.0/skills',
        pluginName: 'pstack-manifest'
      },
      {
        path: '/home/dev/.claude/plugins/cache/fallback/1.0.0/skills',
        pluginName: 'fallback'
      }
    ])
  })

  it('keeps fallback plugin names when reading WSL plugin manifests fails', async () => {
    const installedPlugins = JSON.stringify({
      plugins: {
        'pstack@cursor-plugins': [
          { scope: 'user', installPath: '/home/dev/.claude/plugins/cache/pstack/1.0.0' }
        ]
      }
    })
    const userSettings = JSON.stringify({
      enabledPlugins: { 'pstack@cursor-plugins': true }
    })

    runWslProcessMock
      .mockResolvedValueOnce(
        wslOk(encodeMetadataRecords([installedPlugins, userSettings, null, null]))
      )
      .mockResolvedValueOnce({ code: 1, stdout: '', stderr: 'timeout', timedOut: true })

    const roots = await discoverClaudePluginSkillSourcesInWsl({
      distro: 'Ubuntu',
      homeDir: '/home/dev',
      cwd: '/home/dev/repo'
    })

    expect(roots.map((root) => ({ path: root.path, pluginName: root.pluginName }))).toEqual([
      { path: '/home/dev/.claude/plugins/cache/pstack/1.0.0/skills', pluginName: 'pstack' }
    ])
  })

  it('skips the manifest read when includeManifestNames is false', async () => {
    const installedPlugins = JSON.stringify({
      plugins: {
        'pstack@cursor-plugins': [
          { scope: 'user', installPath: '/home/dev/.claude/plugins/cache/pstack/1.0.0' }
        ]
      }
    })
    const userSettings = JSON.stringify({
      enabledPlugins: { 'pstack@cursor-plugins': true }
    })

    runWslProcessMock.mockResolvedValueOnce(
      wslOk(encodeMetadataRecords([installedPlugins, userSettings, null, null]))
    )

    const roots = await discoverClaudePluginSkillSourcesInWsl({
      distro: 'Ubuntu',
      homeDir: '/home/dev',
      cwd: '/home/dev/repo',
      includeManifestNames: false
    })

    expect(runWslProcessMock).toHaveBeenCalledTimes(1)
    expect(roots.map((root) => root.pluginName)).toEqual(['pstack'])
  })
})
