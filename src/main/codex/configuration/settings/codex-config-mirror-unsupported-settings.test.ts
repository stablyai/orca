import { describe, expect, it } from 'vitest'
import { parse as parseToml } from 'smol-toml'
import { mergeSystemCodexConfigIntoRuntime } from './codex-config-mirror-merge'
import { prepareSystemConfigForRuntimeMirror } from './codex-config-mirror-source'

const SOURCE_DIR = '/Users/example/.codex'
const SOURCE_HOME = { path: SOURCE_DIR, realPath: SOURCE_DIR }
const MIRROR_HOMES = {
  system: SOURCE_HOME,
  runtime: { path: '/orca/home', realPath: '/orca/home' }
}

function mirror(config: string): string {
  return prepareSystemConfigForRuntimeMirror(config, SOURCE_HOME)
}

describe('prepareSystemConfigForRuntimeMirror desktop-only keys', () => {
  it('removes desktop settings inside inline parents while preserving the other entries', () => {
    const input = [
      'sandbox_workspace_write = { "notify" = ["desktop"], writable_roots = ["/a,b", "/work"] } # roots',
      'computer_use = { enabled = true, windows = { keep = "},#", always_allowed_app_ids = { "Code.exe" = true } } }',
      'notify = ["notify-send"]'
    ].join('\r\n')
    const output = mirror(input)
    expect(parseToml(output)).toEqual({
      sandbox_workspace_write: { writable_roots: ['/a,b', '/work'] },
      computer_use: { enabled: true, windows: { keep: '},#' } },
      notify: ['notify-send']
    })
    expect(output).toContain('writable_roots = ["/a,b", "/work"] } # roots\r\n')
    expect(mirror(output)).toBe(output)
  })

  it('matches escaped TOML keys and retains distinct literal key spellings', () => {
    const input = [
      String.raw`"sandbox\x5fworkspace_write" = { "\x6Eotify" = true, '\x6Eotify' = true }`,
      String.raw`[computer_use."\x77indows"]`,
      String.raw`"always_allowed_app_\x69ds" = { editor = true }`,
      'enabled = true'
    ].join('\n')

    expect(parseToml(mirror(input))).toEqual({
      sandbox_workspace_write: { [String.raw`\x6Eotify`]: true },
      computer_use: { windows: { enabled: true } }
    })
  })

  it('keeps the next server table when its quoted name contains Unicode separators', () => {
    const name = 'dev\u2028server\u2029one'
    const config = [
      '[computer_use.windows.always_allowed_app_ids]',
      'editor = true',
      `[mcp_servers."${name}"]`,
      'command = "test-server"'
    ].join('\n')

    expect(parseToml(mirror(config))).toEqual({
      mcp_servers: { [name]: { command: 'test-server' } }
    })
  })

  it('keeps multiline sibling values and quoted dotted keys in an inline parent', () => {
    const input = [
      '[computer_use]',
      'windows = {',
      '  # keep the user settings verbatim',
      '  "always_allowed_app_ids.literal" = """',
      '}, always_allowed_app_ids = fake',
      '""",',
      '  always_allowed_app_ids."Code.exe" = true,',
      '  "display.name" = "My App",',
      '} # windows'
    ].join('\r\n')
    const output = mirror(input)
    expect(parseToml(output)).toEqual({
      computer_use: {
        windows: {
          'always_allowed_app_ids.literal': '}, always_allowed_app_ids = fake\r\n',
          'display.name': 'My App'
        }
      }
    })
    expect(output).toContain(
      '# keep the user settings verbatim\r\n  "always_allowed_app_ids.literal" = """\r\n'
    )
    expect(output).toContain('"display.name" = "My App",\r\n} # windows')
    expect(mirror(output)).toBe(output)
  })

  it('drops the desktop approval table and nested notify key, and keeps the shared notify setting', () => {
    const input = [
      'model = "gpt-5.4"',
      'notify = ["notify-send"]',
      'approval_policy = "on-request"',
      'sandbox_workspace_write.notify = "desktop"',
      '',
      '[sandbox_workspace_write]',
      'writable_roots = ["/work"]',
      'notify = ["desktop-toast"]',
      '',
      '[computer_use.windows.always_allowed_app_ids]',
      '"Code.exe" = true',
      '',
      '[features]',
      'daemon_auto_start = false',
      ''
    ].join('\n')

    expect(mirror(input)).toBe(
      [
        'model = "gpt-5.4"',
        'notify = ["notify-send"]',
        'approval_policy = "on-request"',
        '',
        '[sandbox_workspace_write]',
        'writable_roots = ["/work"]',
        '',
        '[features]',
        'daemon_auto_start = false',
        ''
      ].join('\n')
    )
  })

  it('drops a multiline sandbox notify value and an inline approval table', () => {
    const input = [
      '[sandbox_workspace_write]',
      'notify = [',
      '  "desktop-toast",',
      ']',
      'writable_roots = ["/work"]',
      '',
      '[computer_use.windows]',
      'always_allowed_app_ids = { "Code.exe" = true }',
      'always_allowed_app_ids."Code.exe" = true',
      'enabled = true',
      ''
    ].join('\n')

    expect(mirror(input)).toBe(
      [
        '[sandbox_workspace_write]',
        'writable_roots = ["/work"]',
        '',
        '[computer_use.windows]',
        'enabled = true',
        ''
      ].join('\n')
    )
  })

  it('keeps Windows CRLF on the lines it retains', () => {
    const input =
      'notify = ["notify-send"]\r\n[sandbox_workspace_write]\r\nnotify = ["desktop-toast"]\r\nwritable_roots = ["/work"]\r\n'

    expect(mirror(input)).toBe(
      'notify = ["notify-send"]\r\n[sandbox_workspace_write]\r\nwritable_roots = ["/work"]\r\n'
    )
    expect(
      mirror(
        'notify = ["keep"]\r\n[computer_use.windows.always_allowed_app_ids]\r\n"Code.exe" = true\r\n'
      )
    ).toBe('notify = ["keep"]\r\n')
    expect(mirror('notify = ["keep"]\n[computer_use.windows.always_allowed_app_ids]\n')).toBe(
      'notify = ["keep"]\n'
    )
    expect(mirror('notify = ["keep"]\r')).toBe('notify = ["keep"]\r')
  })

  it('does not copy those keys back onto a managed config that already dropped them', () => {
    const system = [
      'notify = ["notify-send"]',
      '',
      '[sandbox_workspace_write]',
      'writable_roots = ["/work"]',
      'notify = ["desktop-toast"]',
      '',
      '[computer_use.windows.always_allowed_app_ids]',
      '"Code.exe" = true',
      ''
    ].join('\n')
    const runtime = [
      'notify = ["notify-send"]',
      '',
      '[sandbox_workspace_write]',
      'writable_roots = ["/work"]',
      ''
    ].join('\n')

    const managed = [
      'notify = ["notify-send"]',
      '',
      '[sandbox_workspace_write]',
      'writable_roots = ["/work"]',
      ''
    ].join('\n')

    expect(mergeSystemCodexConfigIntoRuntime(runtime, mirror(system), MIRROR_HOMES)).toBe(managed)
    expect(mergeSystemCodexConfigIntoRuntime(system, mirror(system), MIRROR_HOMES)).toBe(managed)
  })
})
