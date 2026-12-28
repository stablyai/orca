import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { removeTree } from '#shared/file-write/windows-transient-lock-removal'
import { getManagedScript } from './hook-script'
import { getRemoteManagedEventCommand, getWindowsManagedLifecycleHook } from './hook-settings'

const windows = process.platform === 'win32'
const systemRoot = process.env.SystemRoot ?? 'C:\\Windows'
const PLUGIN_ROOT = '/data/claude-hook-plugin/orca-status-hooks'

describe("the plugin's copy of Orca's Claude hook", () => {
  let root: string
  let home: string
  let script: string
  let server: Server
  let port: number
  let posts: number

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'orca-claude-plugin-copy-'))
    home = join(root, 'Zoë 文 & Co')
    mkdirSync(join(home, '.claude'), { recursive: true })
    script = join(root, windows ? 'claude-hook.cmd' : 'claude-hook.sh')
    writeFileSync(
      script,
      getManagedScript('local', { skipExternalClaudeHooks: true, decidesPreToolUse: true })
    )
    posts = 0
    server = createServer((request, response) => {
      posts += 1
      request.resume().on('end', () => response.writeHead(204).end())
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') {
      throw new Error('Expected a loopback server port')
    }
    port = address.port
  })

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await removeTree(root)
  })

  async function postsFor(env: NodeJS.ProcessEnv): Promise<number> {
    const before = posts
    const result = await runProcess({
      program: windows ? join(systemRoot, 'System32', 'cmd.exe') : '/bin/sh',
      args: windows ? ['/d', '/v:off', '/c', '@"%ORCA_TEST_HOOK%"'] : [script],
      windowsVerbatimArguments: windows,
      cwd: root,
      env: {
        ...(windows ? { SystemRoot: systemRoot } : { PATH: '/usr/bin:/bin' }),
        HOME: home,
        USERPROFILE: home,
        TEMP: root,
        TMP: root,
        ORCA_TEST_HOOK: script,
        ORCA_AGENT_HOOK_PORT: String(port),
        ORCA_AGENT_HOOK_TOKEN: 'fixture-token',
        ORCA_PANE_KEY: 'fixture-pane',
        ...env
      },
      input: '{"hook_event_name":"Stop"}',
      timeoutMs: 10_000,
      terminationBarrier: true
    })
    expect(result).toMatchObject({ code: 0, stderr: '', timedOut: false })
    expect(result.stdout.trim()).toBe('{}')
    return posts - before
  }

  const settings = (command: string, event = 'Stop'): string =>
    JSON.stringify({ hooks: { [event]: [{ hooks: [{ type: 'command', command }] }] } })

  // Runs the real hook script about 15 times, which is slow on Windows runners.
  it('reports only while the settings file Claude reads has no Orca hook', async () => {
    const file = join(home, '.claude', 'settings.json')
    const plugin = { CLAUDE_PLUGIN_ROOT: PLUGIN_ROOT }
    expect(await postsFor(plugin)).toBe(1)

    const folder = 'C:\\Users\\u\\.orca\\agent-hooks'
    for (const command of [
      getRemoteManagedEventCommand('Stop', '/home/u/.orca/agent-hooks/claude-hook.sh'),
      `${folder}\\claude-hook.cmd`,
      `${folder}\\claude-hook.cmd`.replaceAll('\\', '/'),
      `${folder}\\orca-agent-hook.exe`,
      getWindowsManagedLifecycleHook('C:\\Zoë & Co\\.orca\\agent-hooks\\claude-hook.cmd').command
    ]) {
      writeFileSync(file, settings(command))
      expect(await postsFor(plugin), command).toBe(0)
      expect(await postsFor({}), command).toBe(1)
    }

    const custom = join(root, 'custom')
    mkdirSync(custom)
    expect(await postsFor({ ...plugin, CLAUDE_CONFIG_DIR: custom })).toBe(1)
    expect(await postsFor({ ...plugin, CLAUDE_CONFIG_DIR: join(home, '.claude') })).toBe(0)

    for (const command of ['/usr/local/bin/claude-hook.sh', `${folder}\\claude-statusline.cmd`]) {
      writeFileSync(file, settings(command))
      expect(await postsFor(plugin), command).toBe(1)
    }
  }, 60_000)

  // Most launches load both copies; a second one would hold a second approval that nobody answers.
  it('asks for approval once, through settings while they hold the hook', async () => {
    const file = join(home, '.claude', 'settings.json')
    const folder = join(root, 'orca-permission-hooks')
    const hooks = join(folder, 'hooks', 'hooks.json')
    const plugin = { CLAUDE_PLUGIN_ROOT: folder }
    mkdirSync(join(folder, 'hooks'), { recursive: true })
    writeFileSync(hooks, '{}')
    const command = windows
      ? 'C:\\Users\\u\\.orca\\agent-hooks\\claude-hook.cmd'
      : getRemoteManagedEventCommand('Stop', '/home/u/.orca/agent-hooks/claude-hook.sh')
    const orca = { matcher: '*', hooks: [{ type: 'command', command, timeout: 10 }] }
    const mine = {
      hooks: [{ args: ['a]', '}'], headers: { a: '"PermissionRequest": [' }, command: 'echo ]}' }],
      matcher: '*'
    }
    const write = (...PermissionRequest: object[]) =>
      writeFileSync(
        file,
        JSON.stringify({ hooks: { Stop: [orca], PermissionRequest, PostToolUse: [orca] } }, null, 2)
      )

    // Settings always keep the hook where only the .cmd runs, so there this copy never posts.
    const alone = windows ? 0 : 1
    write(mine)
    expect(await postsFor(plugin)).toBe(alone)
    for (const rows of [
      [orca],
      [mine, orca],
      [mine, { ...mine, hooks: [...mine.hooks, ...orca.hooks] }]
    ]) {
      write(...rows)
      expect(await postsFor(plugin), JSON.stringify(rows)).toBe(0)
      expect(await postsFor({})).toBe(1)
    }

    // A session keeps the plugin's hook after Orca's hooks are turned off.
    writeFileSync(file, '{}')
    expect(await postsFor(plugin)).toBe(alone)
    rmSync(hooks)
    expect(await postsFor(plugin)).toBe(0)
  }, 60_000)
})
