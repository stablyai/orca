import { expect, it } from 'vitest'
import {
  CLAUDE_MCP_SERVERS_INITIALIZE_DELIVERY,
  CLAUDE_PLUGIN_DIR_FLAG,
  createClaudeCliFlagSupport
} from './claude-cli-flag-support'

it('expires managed-settings flag refusals after the TTL while keeping unknown-option refusals', async () => {
  let now = 1_000
  const support = createClaudeCliFlagSupport({
    probe: async () => '2.1.94',
    keyOf: async () => '/usr/bin/claude\n1\n/repo',
    budgetMs: 500,
    now: () => now,
    managedRefusalTtlMs: 60_000
  })
  const launch = { command: 'claude', cwd: '/repo', env: { CLAUDE_CONFIG_DIR: '/acct-a' } }

  expect(await support.check(CLAUDE_PLUGIN_DIR_FLAG, launch)).toBe('supported')

  support.observeExit(
    launch,
    new Error(
      "--plugin-dir is disabled by your organization's managed settings (disableSideloadFlags)"
    )
  )
  await Promise.resolve()

  expect(await support.check(CLAUDE_PLUGIN_DIR_FLAG, launch)).toBe('unsupported')

  now += 60_000
  expect(await support.check(CLAUDE_PLUGIN_DIR_FLAG, launch)).toBe('supported')

  support.observeExit(launch, new Error("unknown option '--plugin-dir'"))
  await Promise.resolve()

  now += 600_000
  expect(await support.check(CLAUDE_PLUGIN_DIR_FLAG, launch)).toBe('unsupported')
})

it('proves stdin MCP server delivery from 2.1.326 and remembers a CLI that refused it', async () => {
  const supportAt = (version: string) =>
    createClaudeCliFlagSupport({
      probe: async () => version,
      keyOf: async () => `/usr/bin/claude\n${version}\n/repo`,
      budgetMs: 500,
      now: () => 0
    })
  const launch = { command: 'claude', cwd: '/repo', env: {} }
  // 2.1.261 through 2.1.325 take the flag but start without the servers.
  expect(await supportAt('2.1.325').check(CLAUDE_MCP_SERVERS_INITIALIZE_DELIVERY, launch)).toBe(
    'unsupported'
  )

  for (const refusal of [
    // The SDK's words when it ends the session, as Orca's control request rethrows them.
    'This Claude Code (version 2.1.300) is too old to read MCP servers from the initialize request, so it started without them.',
    "claude stream-json exited (code 1): error: unknown option '--await-initialize'"
  ]) {
    const support = supportAt('2.1.326')
    expect(await support.check(CLAUDE_MCP_SERVERS_INITIALIZE_DELIVERY, launch)).toBe('supported')
    support.observeExit(launch, new Error(refusal))
    await Promise.resolve()
    expect(await support.check(CLAUDE_MCP_SERVERS_INITIALIZE_DELIVERY, launch)).toBe('unsupported')
  }
})
