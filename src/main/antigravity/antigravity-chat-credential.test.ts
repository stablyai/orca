import { expect, it } from 'vitest'
import { agyOpensHostBrowser } from './antigravity-chat-credential'

it('reports host browser launch for local desktop environments and skips SSH or headless Linux', () => {
  expect(agyOpensHostBrowser({}, 'darwin')).toBe(true)
  expect(agyOpensHostBrowser({}, 'win32')).toBe(true)
  expect(agyOpensHostBrowser({ DISPLAY: ':0' }, 'linux')).toBe(true)
  expect(agyOpensHostBrowser({ WAYLAND_DISPLAY: 'wayland-0' }, 'linux')).toBe(true)

  expect(agyOpensHostBrowser({ SSH_CONNECTION: '1 2 3 4' }, 'darwin')).toBe(false)
  expect(agyOpensHostBrowser({ SSH_CLIENT: '1 2 3', DISPLAY: ':0' }, 'linux')).toBe(false)
  expect(agyOpensHostBrowser({ SSH_TTY: '/dev/pts/0', DISPLAY: ':0' }, 'linux')).toBe(false)
  expect(agyOpensHostBrowser({ ssh_client: '1 2 3' }, 'win32')).toBe(false)
  expect(agyOpensHostBrowser({}, 'linux')).toBe(false)
  expect(agyOpensHostBrowser({ DISPLAY: '   ' }, 'linux')).toBe(false)
})
