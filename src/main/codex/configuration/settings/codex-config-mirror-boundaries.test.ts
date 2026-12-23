import { expect, it } from 'vitest'
import {
  prepareSystemConfigForFreshRuntimeMirror,
  prepareSystemConfigForRuntimeMirror
} from './codex-config-mirror-source'
import { mergeSystemCodexConfigIntoRuntime } from './codex-config-mirror-merge'

it('does not mirror an account-only UI grant into a new or existing account', () => {
  const home = { path: '/system/.codex', realPath: '/system/.codex' }
  const plugin = 'example@demo:hooks/hooks.json:post_tool_use:0:0'
  const project = '/repos/example/.codex/hooks.json:session_start:0:0'
  const terminal = '/repos/example/.codex/hooks.json:session_start:0:1'
  const trust = (key: string, hash: string) => `[hooks.state."${key}"]\ntrusted_hash = "${hash}"\n`
  const existing = trust(plugin, 'other-account')
  const system = `${trust(plugin, 'approved-plugin')}orca_account_only = true\n${trust(project, 'approved-project')}orca_account_only = true\n${trust(terminal, 'shared-terminal')}`
  const fresh = prepareSystemConfigForFreshRuntimeMirror(system, home)
  const mirrored = mergeSystemCodexConfigIntoRuntime(
    existing,
    prepareSystemConfigForRuntimeMirror(system, home),
    {
      system: home,
      runtime: { path: '/orca/home', realPath: '/orca/home' }
    }
  )
  expect(fresh).toContain('shared-terminal')
  expect(mirrored).toContain('shared-terminal')
  expect(mirrored).toContain('other-account')
  for (const result of [fresh, mirrored]) {
    expect(result).not.toMatch(/approved-(plugin|project)/)
    expect(result).not.toContain('orca_account_only')
  }
  const inline = `[hooks.state]\n"${plugin}" = { trusted_hash = "approved-plugin", orca_account_only = true }\n"${terminal}" = { trusted_hash = "shared-terminal" }\n`
  const inlineMirrored = prepareSystemConfigForFreshRuntimeMirror(inline, home)
  expect(inlineMirrored).toContain('shared-terminal')
  expect(inlineMirrored).not.toContain('approved-plugin')
})

const block = (home: string, opening = '# example block begins\n') => `[projects."/example"]
trust_level = "trusted"
${opening}[[hooks.PreToolUse]]
matcher = "Bash"
[[hooks.PreToolUse.hooks]]
type = "command"
command = "true"
[hooks.state."${home}/config.toml:pre_tool_use:0:0"]
enabled = true
trusted_hash = "example"
[mcp_servers.example]
url = "https://example.invalid"
# example block ends
`
const merge = (
  runtime: string,
  system: string,
  realPaths = { system: '/system/.codex', runtime: '/orca/home' }
): string =>
  mergeSystemCodexConfigIntoRuntime(runtime, system, {
    system: { path: '/system/.codex', realPath: realPaths.system },
    runtime: { path: '/orca/home', realPath: realPaths.runtime }
  })

it('keeps runtime-owned tables, including home-keyed hook trust, inside comment-delimited blocks', () => {
  const system = `model = "new"\n${block('/system/.codex')}`
  const expected = `model = "new"

[projects."/example"]
trust_level = "trusted"
# example block begins

[[hooks.PreToolUse]]
matcher = "Bash"

[[hooks.PreToolUse.hooks]]
type = "command"
command = "true"

[hooks.state."/orca/home/config.toml:pre_tool_use:0:0"]
enabled = true
trusted_hash = "example"

[mcp_servers.example]
url = "https://example.invalid"
# example block ends
`
  expect(merge(`model = "old"\n${block('/orca/home')}`, system)).toBe(expected)
  expect(merge(expected, system)).toBe(expected)
  // Earlier releases moved these tables, with the opening marker, past the closing marker.
  const reordered = `model = "old"
[[hooks.PreToolUse]]
matcher = "Bash"
[[hooks.PreToolUse.hooks]]
type = "command"
command = "true"
[mcp_servers.example]
url = "https://example.invalid"
# example block ends
[projects."/example"]
trust_level = "trusted"
# example block begins
[hooks.state."/orca/home/config.toml:pre_tool_use:0:0"]
enabled = true
trusted_hash = "example"
`
  expect(merge(reordered, system)).toBe(expected)
  // A marker removed from ~/.codex must not survive in the managed copy.
  const withoutMarker = merge(expected, `model = "new"\n${block('/system/.codex', '')}`)
  expect(withoutMarker).not.toContain('# example block begins')
  expect(withoutMarker).toContain('[hooks.state."/orca/home/config.toml:pre_tool_use:0:0"]')
})

it('does not replace a case-drifted WSL entry with revoked runtime trust', () => {
  const runtime = String.raw`[projects.'\\wsl.localhost\Ubuntu\home\user\repo']
trust_level = "trusted"
`
  const system = String.raw`[projects.'\\wsl.localhost\Ubuntu\home\User\Repo']
trust_level = "untrusted"
[projects.'\\wsl.localhost\Ubuntu\home\user\repo']
# no trust grant
`
  const merged = merge(runtime, system)
  expect(merged).toContain('trust_level = "untrusted"')
  expect(merged).not.toContain('trust_level = "trusted"')
  expect(merge(merged, system)).not.toContain('trust_level = "trusted"')
  expect(merge(runtime, system.replace('# no trust grant', 'trust_level = "trusted"'))).toContain(
    runtime.trim()
  )
})

it('keeps Windows separator variants of one home-keyed hook in place across syncs', () => {
  const variants = (
    home: string
  ): string => String.raw`[hooks.state.'${home}\config.toml:pre_tool_use:0:0']
trusted_hash = "backslash"
[hooks.state.'${home.replaceAll('\\', '/')}/config.toml:pre_tool_use:0:0']
trusted_hash = "slash"
`
  const runtimeHome = String.raw`C:\Users\me\.orca\codex`
  const systemHome = String.raw`C:\Users\me\.codex`
  const system = `model = "new"\n${variants(systemHome)}`
  const mergeWindows = (runtime: string): string =>
    mergeSystemCodexConfigIntoRuntime(runtime, system, {
      system: { path: systemHome, realPath: systemHome },
      runtime: { path: runtimeHome, realPath: runtimeHome }
    })
  const merged = mergeWindows(`model = "old"\n${variants(runtimeHome)}`)
  expect(merged.indexOf('"backslash"')).toBeLessThan(merged.indexOf('"slash"'))
  expect(merged).toContain(String.raw`[hooks.state.'C:\Users\me\.orca\codex\config.toml`)
  expect(merged).not.toContain(String.raw`.codex\config.toml`)
  expect(mergeWindows(merged)).toBe(merged)
})

it("matches hook trust keyed by either home's resolved real path without touching the filesystem", () => {
  const realPaths = { system: '/dotfiles/codex', runtime: '/data/orca/home' }
  const merged = merge(
    `model = "old"\n${block(realPaths.runtime)}`,
    `model = "new"\n${block(realPaths.system)}`,
    realPaths
  )
  expect(merged).toContain('[hooks.state."/data/orca/home/config.toml:pre_tool_use:0:0"]')
  expect(merged).not.toContain('/dotfiles/codex')
  expect(merged.indexOf('[hooks.state.')).toBeLessThan(merged.indexOf('# example block ends'))
})
