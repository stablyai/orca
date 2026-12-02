import { describe, expect, it } from 'vitest'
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
