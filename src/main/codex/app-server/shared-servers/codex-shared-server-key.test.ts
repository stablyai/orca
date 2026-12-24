import { describe, expect, it } from 'vitest'
import { codexSharedServerSpec } from './codex-shared-server-key'

const VERSION = 'codex-cli 0.167.0'

const launch = (cwd: string, args: string[]) => ({
  command: '/usr/local/bin/codex',
  args: [...args, 'app-server'],
  cwd,
  env: { CODEX_HOME: '/home/a/.codex' }
})

describe('shared Codex server key', () => {
  it("shares across folders with Orca's own hooks-off override", async () => {
    const hooksOff = [
      '-c',
      'hooks.state={"/home/a/.codex/hooks.json:stop:0:0"={enabled=false},"/home/a/.codex/hooks.json:pre_tool_use:0:1"={enabled=false}}'
    ]
    const a = await codexSharedServerSpec(launch('/repo/wt-a', hooksOff), [], VERSION)
    const b = await codexSharedServerSpec(launch('/repo/wt-b', hooksOff), [], VERSION)
    expect(a.key).toBe(b.key)
  })

  it('shares plugin-free read-only chats across folders without pinning a worktree', async () => {
    const pluginsOff = ['-c', 'features.plugins=false']
    const a = await codexSharedServerSpec(launch('/repo/wt-a', pluginsOff), [], VERSION)
    const b = await codexSharedServerSpec(launch('/repo/wt-b', pluginsOff), [], VERSION)
    const normal = await codexSharedServerSpec(launch('/repo/wt-a', []), [], VERSION)
    expect(a.key).toBe(b.key)
    expect(a.launch.cwd).toBe('/home/a/.codex')
    expect(a.key).not.toBe(normal.key)
  })

  // Codex skips only CODEX_HOME's own .codex, so a server in home would load ~/.codex as a project.
  it('starts the server in its CODEX_HOME, never home', async () => {
    const a = await codexSharedServerSpec(launch('/repo/wt-a', []), [], VERSION)
    expect(a.launch.cwd).toBe('/home/a/.codex')
  })

  it.each([
    'model_instructions_file="./AGENTS.extra.md"',
    'hooks.state={".codex/hooks.json:stop:0:0"={enabled=false}}'
  ])('keeps the folder for a user --config value Codex may resolve from it: %s', async (value) => {
    const config = ['-c', value]
    const a = await codexSharedServerSpec(launch('/repo/wt-a', config), [], VERSION)
    const b = await codexSharedServerSpec(launch('/repo/wt-b', config), [], VERSION)
    expect(a.key).not.toBe(b.key)
    expect(a.launch.cwd).toBe('/repo/wt-a')
  })

  it('never shares a Codex whose version is unknown', async () => {
    const a = await codexSharedServerSpec(launch('/repo/wt-a', []), [], null)
    const b = await codexSharedServerSpec(launch('/repo/wt-a', []), [], null)
    expect(a.key).not.toBe(b.key)
  })

  it('requests immediate unload when supported and keys explicit delays separately', async () => {
    const config = ['-c', 'model_provider=custom']
    const stock = launch('/repo/wt-a', config)
    const immediate = await codexSharedServerSpec(stock, [], VERSION)
    const older = await codexSharedServerSpec(stock, [], '0.153.0')
    const explicit = launch('/repo/wt-a', [...config, '--config=thread_unload_delay_secs=30'])
    const delayed = await codexSharedServerSpec(explicit, [], VERSION)

    expect(immediate.launch.args).toEqual([
      ...config,
      '-c',
      'thread_unload_delay_secs=0',
      'app-server'
    ])
    expect(older.launch.args).toEqual(stock.args)
    expect(delayed.launch.args).toEqual(explicit.args)
    expect(immediate.key).not.toBe(delayed.key)
  })
})
