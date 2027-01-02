import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { upsertHookTrustContent } from '../../trust/toml/config-toml-hook-trust-edit'
import { syncSystemConfigIntoManagedCodexHome } from './codex-config-mirror'
import { mergeSystemCodexConfigIntoRuntime } from './codex-config-mirror-merge'
import { rewriteRelativePathConfigValues } from './codex-config-path-reference-rewrite'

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
  }).content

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
    }).content
  const merged = mergeWindows(`model = "old"\n${variants(runtimeHome)}`)
  expect(merged.indexOf('"backslash"')).toBeLessThan(merged.indexOf('"slash"'))
  expect(merged).toContain(String.raw`[hooks.state.'C:\Users\me\.orca\codex\config.toml`)
  expect(merged).not.toContain(String.raw`.codex\config.toml`)
  expect(mergeWindows(merged)).toBe(merged)
})

it('settles byte-identical across repeated mirror and approval passes on Windows layouts', () => {
  const runtimeHome = String.raw`C:\Users\me\AppData\Roaming\orca\codex-account`
  const systemHome = String.raw`C:\Users\me\.codex`
  const runtimeHooks = `${runtimeHome}\\hooks.json`
  const system = [
    'model = "gpt-5"',
    '',
    '[hooks.state]',
    '',
    `[hooks.state.'${systemHome}\\hooks.json:session_start:0:0']`,
    'enabled = true',
    'trusted_hash = "sha256:SYS1"',
    '# user comment after system approval',
    `[hooks.state.'${systemHome}\\hooks.json:stop:0:0']`,
    'enabled = false',
    'trusted_hash = "sha256:SYS2"',
    '',
    `[hooks.state.'${runtimeHooks}:stop:0:0']`,
    'enabled = false',
    'trusted_hash = "sha256:OWN"',
    '',
    '# keep trailing table comment',
    '[features]',
    'daemon_auto_start = false',
    ''
  ].join('\n')
  const homes = {
    system: { path: systemHome, realPath: systemHome },
    runtime: { path: runtimeHome, realPath: runtimeHome }
  }
  const entries = [
    {
      sourcePath: runtimeHooks,
      eventLabel: 'session_start' as const,
      groupIndex: 0,
      handlerIndex: 0,
      command: 'echo start',
      trustedHash: 'sha256:RUN1',
      enabled: true
    },
    {
      sourcePath: runtimeHooks,
      eventLabel: 'stop' as const,
      groupIndex: 0,
      handlerIndex: 0,
      command: 'echo stop',
      trustedHash: 'sha256:RUN2',
      enabled: false
    }
  ]

  const mirror = (current: string): string =>
    mergeSystemCodexConfigIntoRuntime(current, system, homes).content
  const runPass = (current: string): string => upsertHookTrustContent(mirror(current), entries)

  const pass1 = runPass('model = "gpt-5"\n')
  const pass2 = runPass(pass1)
  const mirrored3 = mirror(pass2)
  const pass3 = upsertHookTrustContent(mirrored3, entries)

  expect(mirrored3).toBe(pass2)
  expect(pass3).toBe(pass2)
  expect(pass3).toContain('# user comment after system approval')
  expect(pass3).toContain('# keep trailing table comment')
  expect(pass3).toContain(`[hooks.state.'${runtimeHooks}:session_start:0:0']`)
  expect(pass3).toContain(`[hooks.state.'${runtimeHooks.replaceAll('\\', '/')}:session_start:0:0']`)
  expect(pass3).toContain(`[hooks.state.'${runtimeHooks}:stop:0:0']`)
  expect(pass3).toContain(`[hooks.state.'${runtimeHooks.replaceAll('\\', '/')}:stop:0:0']`)
  expect(pass3).toContain('enabled = false')
})

it('does not rewrite commented-out relative path settings under wildcard TOML tables', () => {
  const input = [
    '[agents]',
    '# reviewer.config_file = "reviewer.toml"',
    '  # indented.config_file = "indented.toml"',
    'active.config_file = "active.toml"',
    '',
    '[profiles]',
    '# fast.model_instructions_file = "fast.md"',
    'fast.model_instructions_file = "live-fast.md"',
    '',
    '[model_providers]',
    '# custom.auth.cwd = "./auth"',
    'custom.auth.cwd = "./live-auth"',
    ''
  ].join('\n')

  const expected = [
    '[agents]',
    '# reviewer.config_file = "reviewer.toml"',
    '  # indented.config_file = "indented.toml"',
    "active.config_file = '/system/.codex/active.toml'",
    '',
    '[profiles]',
    '# fast.model_instructions_file = "fast.md"',
    "fast.model_instructions_file = '/system/.codex/live-fast.md'",
    '',
    '[model_providers]',
    '# custom.auth.cwd = "./auth"',
    "custom.auth.cwd = '/system/.codex/live-auth'",
    ''
  ].join('\n')

  expect(rewriteRelativePathConfigValues(input, '/system/.codex')).toBe(expected)
})

const approval = (tool: string): string =>
  `\n[mcp_servers.notes.tools.${tool}]\napproval_mode = "approve"\n`

function createSyncedAccount(systemConfig: string): {
  system: string
  account: string
  sync: () => string
} {
  const root = mkdtempSync(join(tmpdir(), 'codex-tool-approvals-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const homes = { systemHomePath: join(root, 'system'), runtimeHomePath: join(root, 'account') }
  mkdirSync(homes.systemHomePath)
  mkdirSync(homes.runtimeHomePath)
  const system = join(homes.systemHomePath, 'config.toml')
  const account = join(homes.runtimeHomePath, 'config.toml')
  const sync = (): string => {
    expect(syncSystemConfigIntoManagedCodexHome(homes)).toBe(true)
    return readFileSync(account, 'utf8')
  }
  writeFileSync(system, systemConfig)
  sync()
  return { system, account, sync }
}

it('keeps an approval saved in the account, but not one ~/.codex withdrew or for a changed server', () => {
  const server = 'model = "a"\n\n[mcp_servers.notes]\ncommand = "notes"\n'
  const { system, account, sync } = createSyncedAccount(server + approval('shared'))
  writeFileSync(account, readFileSync(account, 'utf8') + approval('own'))

  expect(sync()).toContain(approval('own'))
  expect(sync()).toContain(approval('shared'))
  expect(readFileSync(system, 'utf8')).toBe(server + approval('shared'))

  writeFileSync(system, server)
  const withdrawn = sync()
  expect(withdrawn).toContain(approval('own'))
  expect(withdrawn).not.toContain('shared')

  writeFileSync(account, withdrawn.replace('"notes"\n', '"notes"\nenabled = false\n'))
  expect(sync()).not.toContain('approval_mode')

  writeFileSync(account, withdrawn)
  writeFileSync(system, `${server}args = ["--other"]\n`)
  expect(sync()).not.toContain('approval_mode')

  // Codex cannot load a config whose server has only tool settings.
  writeFileSync(account, readFileSync(account, 'utf8') + approval('own'))
  writeFileSync(system, 'model = "a"\n')
  expect(sync()).not.toContain('mcp_servers')
})

it('keeps a connector approval, but not for a connector or tool the account turned off', () => {
  const { account, sync } = createSyncedAccount('model = "a"\n')
  const saved = '[apps.calendar.tools.list]\napproval_mode = "approve"\n'
  const synced = readFileSync(account, 'utf8')
  writeFileSync(account, `${synced}\n${saved}`)
  expect(sync()).toContain(saved)

  writeFileSync(account, `${synced}\n[apps.calendar]\nenabled = false\n\n${saved}`)
  expect(sync()).not.toContain('apps')

  writeFileSync(account, `${synced}\n${saved}enabled = false\n`)
  expect(sync()).not.toContain('apps')
})

it('restores an emptied ~/.codex without the tool approvals, but with every other tool setting', () => {
  const config = `model_context_window = 9007199254740993

[mcp_servers.notes]
command = "notes"
tools.find.approval_mode = "approve"
tools.edit = { approval_mode = "approve", output_token_limit = 9 }

[apps.calendar.tools]
list = { approval_mode = "approve" }
delete = { enabled = false }
`
  const { system, account, sync } = createSyncedAccount(config.replaceAll('\n', '\r\n'))
  writeFileSync(account, readFileSync(account, 'utf8') + approval('own'))
  sync()
  writeFileSync(system, '')
  writeFileSync(account, `model_reasoning_effort = "high"\n${readFileSync(account, 'utf8')}`)

  expect(sync()).toContain(approval('own'))
  expect(readFileSync(system, 'utf8').replaceAll('\r\n', '\n'))
    .toBe(`model_reasoning_effort = "high"
model_context_window = 9007199254740993

[mcp_servers.notes]
command = "notes"

[apps.calendar.tools]
delete = { enabled = false }

[mcp_servers.notes.tools.edit]
output_token_limit = 9
`)
})
