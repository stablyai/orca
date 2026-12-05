import { describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parse as parseToml } from 'smol-toml'
import { parseTomlKeyPath } from '../toml/config-toml-key-path'
import { syncSystemConfigIntoManagedCodexHome } from './codex-config-mirror'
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

async function mirrorOnDisk(config: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'orca-mirror-'))
  const systemHomePath = join(root, 'system')
  const runtimeHomePath = join(root, 'runtime')
  try {
    await Promise.all([mkdir(systemHomePath), mkdir(runtimeHomePath)])
    await writeFile(join(systemHomePath, 'config.toml'), config)
    syncSystemConfigIntoManagedCodexHome({ systemHomePath, runtimeHomePath })
    return await readFile(join(runtimeHomePath, 'config.toml'), 'utf8')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

describe('prepareSystemConfigForRuntimeMirror desktop-only keys', () => {
  it('keeps settings under an undecoded header until the next table', async () => {
    const header = '[profiles."dev\\q"]'
    const profileSetting =
      'sandbox_workspace_write = { notify = ["profile"], writable_roots = ["/work"] }'
    const profileApps =
      'computer_use = { windows = { always_allowed_app_ids = { editor = true } } }'
    const output = await mirrorOnDisk(
      [
        'sandbox_workspace_write = { notify = ["desktop"], writable_roots = ["/project"] }',
        header,
        profileSetting,
        profileApps,
        '[computer_use.windows]',
        'always_allowed_app_ids = { editor = true }',
        'enabled = true'
      ].join('\n')
    )

    expect(output).toContain([header, profileSetting, profileApps].join('\n'))
    expect(output).toContain('sandbox_workspace_write = { writable_roots = ["/project"] }')
    expect(output).toContain('[computer_use.windows]\nenabled = true')
  })

  it('preserves closing-brace line endings and comments when dropping the last inline member', async () => {
    const kept = 'sandbox_workspace_write = { writable_roots = ["/work"]'
    const ending = '\r\n  # keep this note before the brace\r\n} # end of sandbox\n'
    const windows =
      'computer_use = { windows = { enabled = true, always_allowed_app_ids = { editor = true } } }'
    const output = await mirrorOnDisk(
      `${kept}, notify = [{ text = "},#desktop" }]${ending}${windows}\n`
    )

    expect(output).toContain(kept + ending)
    expect(output).toContain('computer_use = { windows = { enabled = true } }')
    expect(parseToml(output).sandbox_workspace_write).toEqual({ writable_roots: ['/work'] })
  })

  it('keeps the entire inline value of an undecoded dotted key before filtering the next root setting', async () => {
    const profile = [
      'profiles."dev\\q" = {',
      '  label = """',
      '  }',
      '  """,',
      '  options = [',
      '    { text = "}" }, # }',
      '  ],',
      '  nested = {',
      '    sandbox_workspace_write.notify = ["nested"],',
      '  },',
      '  sandbox_workspace_write.notify = ["profile"],',
      '}'
    ].join('\r\n')
    const root = 'sandbox_workspace_write = { notify = ["desktop"], writable_roots = ["/work"] }'
    const output = await mirrorOnDisk([profile, root].join('\r\n'))

    expect(output).toContain(profile)
    expect(output).toContain('sandbox_workspace_write = { writable_roots = ["/work"] }')
  })

  it('filters an ESC-escaped desktop app ID and keeps an ESC-escaped profile', async () => {
    const profile = '[profiles."dev\\e"]\nsandbox_workspace_write = { notify = ["profile"] }'
    const appId = 'always_allowed_app_ids."dev\\e"'
    const output = await mirrorOnDisk(
      [profile, '[computer_use.windows]', `${appId} = true`, 'enabled = true'].join('\n')
    )

    const config = parseToml(output)
    expect(parseTomlKeyPath(appId)?.segments).toEqual(['always_allowed_app_ids', 'dev\u001b'])
    expect(config.computer_use).toEqual({ windows: { enabled: true } })
    expect(config.profiles).toEqual({
      'dev\u001b': { sandbox_workspace_write: { notify: ['profile'] } }
    })
    expect(output).toContain(profile)
  })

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

  it('keeps standalone comments after an omitted table before another header or at EOF', async () => {
    const kept = ['model = "keep"']
    const comments = [
      '  # Keep the daemon disabled on this host.',
      '',
      '\t# This option belongs to the next section.'
    ]
    const nextTable = ['', ...comments, '[features]', 'daemon_auto_start = false', '']
    const skipped = [
      '[computer_use.windows.always_allowed_app_ids]',
      'editor = true',
      '# Introduces another omitted table.',
      '[computer_use.windows.always_allowed_app_ids.additional]',
      'description = """',
      '# This line is part of the omitted string.',
      '[not_a_table]',
      '"""',
      '# Introduces an omitted assignment.',
      'items = [',
      '# This line is inside an omitted array.',
      '"editor",',
      ']',
      'app = {',
      '# This line is inside an omitted inline table.',
      'enabled = true',
      '}'
    ]
    const input = [...kept, ...skipped, ...nextTable].join('\r\n')
    expect(mirror(input)).toBe([...kept, ...nextTable].join('\r\n'))
    expect(await mirrorOnDisk(input)).toContain(comments.join('\r\n'))

    const footer = ['', '  # [features]', '\t# daemon_auto_start = false']
    expect(mirror([...kept, ...skipped, ...footer].join('\r\n'))).toBe(
      [...kept, ...footer].join('\r\n')
    )
    expect(mirror([...kept, ...skipped, '', ''].join('\r\n'))).toBe('model = "keep"\r\n')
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
