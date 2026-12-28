import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { RuntimeClient } from '../client'
import { CORE_HANDLERS } from './cli-lifecycle-handlers'

let root = ''

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  process.exitCode = undefined
  rmSync(root, { recursive: true, force: true })
})

// The command starts Claude itself, so neither a pane launch nor the pane's `claude` function picks its plugins.
it.skipIf(process.platform === 'win32')(
  'starts Claude for orca claude-teams with the approval hook unless the skip variable applies',
  async () => {
    root = mkdtempSync(join(tmpdir(), 'orca-claude-teams-'))
    const write = (file: string, content: string | object) => {
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content))
      return file
    }
    const [repo, hook, seen] = [join(root, 'repo'), join(root, 'permission'), join(root, 'seen')]
    const orca = [{ hooks: [{ type: 'command', command: '/h/.orca/agent-hooks/claude-hook.sh' }] }]
    write(join(hook, 'hooks', 'hooks.json'), { hooks: {} })
    write(join(root, 'config', 'settings.json'), { hooks: { Stop: orca } })
    const script = `#!/bin/sh\nprintf '%s' "$CLAUDE_CODE_PLUGIN_DIRS" > '${seen}'\n`
    const cli = write(join(root, 'bin', 'claude'), script)
    chmodSync(cli, 0o755)
    mkdirSync(repo)
    vi.spyOn(process, 'cwd').mockReturnValue(repo)
    for (const [name, value] of Object.entries({
      HOME: root,
      PATH: `${dirname(cli)}:/usr/bin:/bin`,
      CLAUDE_CONFIG_DIR: join(root, 'config'),
      ORCA_PANE_KEY: 'tab-1:pane',
      ORCA_CLAUDE_PERMISSION_HOOK_PLUGIN_DIR: hook,
      ORCA_CLAUDE_KEEP_PERMISSION_HOOK: undefined,
      CLAUDE_CODE_EVEN_MORE_DANGEROUSLY_SKIP_PERMISSIONS: '1'
    })) {
      vi.stubEnv(name, value)
    }
    const client = new RuntimeClient(root)
    vi.spyOn(client, 'call').mockResolvedValue({
      id: '1',
      ok: true,
      result: { launch: { env: {} } },
      _meta: { runtimeId: 'test' }
    })
    const plugins = async (inherited: string, ...rawArgs: string[]) => {
      vi.stubEnv('CLAUDE_CODE_PLUGIN_DIRS', inherited)
      const context = { client, cwd: repo, flags: new Map(), json: false, rawArgs }
      await CORE_HANDLERS['claude-teams'](context)
      return readFileSync(seen, 'utf8')
    }

    const bypass = '--dangerously-skip-permissions'
    expect(await plugins(`/user/plugin:${hook}`, bypass)).toBe('/user/plugin')
    expect(await plugins('/user/plugin')).toBe(`/user/plugin:${hook}`)
    expect(await plugins('', '--append-system-prompt', bypass)).toBe(hook)
    const project = join(repo, '.claude', 'settings.json')
    for (const settings of [
      { hooks: { PermissionRequest: orca } },
      { permissions: { deny: ['Read(./.env)'] } }
    ]) {
      write(project, settings)
      expect(await plugins('', bypass)).toBe(hook)
    }
    rmSync(project)
    expect(await plugins('', bypass)).toBe('')
    vi.stubEnv('ORCA_CLAUDE_KEEP_PERMISSION_HOOK', '1')
    expect(await plugins('', bypass)).toBe(hook)
  }
)
