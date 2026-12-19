import { expect, it } from 'vitest'
import { getTerminalPaneSearchEntries } from './terminal-search'

it.each([
  {
    hosts: 'a Windows desktop scoped to a Linux host',
    isLocalWindowsHost: true,
    isWindowsTerminalHost: false,
    posixShell: false
  },
  {
    hosts: 'a web client paired to a Windows server',
    isLocalWindowsHost: true,
    isWindowsTerminalHost: true,
    posixShell: false
  },
  {
    hosts: 'a macOS desktop scoped to a Windows host',
    isLocalWindowsHost: false,
    isWindowsTerminalHost: true,
    posixShell: true
  }
])('indexes the Windows shell settings for $hosts', ({ posixShell, ...hosts }) => {
  const titles = getTerminalPaneSearchEntries({ isWindows: false, isMac: false, ...hosts }).map(
    (entry) => entry.title
  )

  expect(titles).toContain('Default shell')
  expect(titles.includes('Terminal shell')).toBe(posixShell)
})

it('indexes only the POSIX shell setting for a macOS desktop scoped to a Linux host', () => {
  const titles = getTerminalPaneSearchEntries({
    isWindows: false,
    isMac: true,
    isLocalWindowsHost: false,
    isWindowsTerminalHost: false
  }).map((entry) => entry.title)

  expect(titles).toContain('Terminal shell')
  expect(titles).not.toContain('Default shell')
})
