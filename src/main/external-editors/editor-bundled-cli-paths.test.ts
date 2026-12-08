import { homedir } from 'node:os'
import { describe, expect, it } from 'vitest'
import { getRemoteSshEditorKind } from '../../shared/editor/launch/remote-ssh-editor-launcher'
import { findBundledEditorCli } from './editor-bundled-cli-paths'

describe('bundled Zed CLI fallback', () => {
  it('finds every macOS Zed channel bundle and keeps it a Zed remote-SSH launcher', () => {
    for (const root of ['/Applications', `${homedir()}/Applications`]) {
      for (const app of ['Zed.app', 'Zed Preview.app', 'Zed Nightly.app']) {
        const bundleCli = `${root}/${app}/Contents/MacOS/cli`
        const found = findBundledEditorCli('zed', 'darwin', (path) => path === bundleCli)

        expect(found).toBe(bundleCli)
        expect(getRemoteSshEditorKind(bundleCli)).toBe('zed')
      }
    }
    expect(findBundledEditorCli('zed', 'linux', () => true)).toBeNull()
  })
})

describe('bundled Positron CLI fallback', () => {
  it('resolves Positron bundled CLI on macOS and Windows and returns null on Linux', () => {
    for (const root of ['/Applications', `${homedir()}/Applications`]) {
      const macCli = `${root}/Positron.app/Contents/Resources/app/bin/code`
      expect(findBundledEditorCli('positron', 'darwin', (path) => path === macCli)).toBe(macCli)
    }

    const prevLocalAppData = process.env.LOCALAPPDATA
    const prevProgramFiles = process.env.ProgramFiles
    try {
      process.env.LOCALAPPDATA = 'C:\\Users\\Alice\\AppData\\Local'
      process.env.ProgramFiles = 'C:\\Program Files'
      const userCli = 'C:\\Users\\Alice\\AppData\\Local\\Programs\\Positron\\bin\\positron.cmd'
      const systemCli = 'C:\\Program Files\\Positron\\bin\\positron.cmd'
      expect(findBundledEditorCli('positron', 'win32', (path) => path === userCli)).toBe(userCli)
      expect(findBundledEditorCli('positron', 'win32', (path) => path === systemCli)).toBe(
        systemCli
      )
    } finally {
      if (prevLocalAppData === undefined) {
        delete process.env.LOCALAPPDATA
      } else {
        process.env.LOCALAPPDATA = prevLocalAppData
      }
      if (prevProgramFiles === undefined) {
        delete process.env.ProgramFiles
      } else {
        process.env.ProgramFiles = prevProgramFiles
      }
    }

    expect(findBundledEditorCli('positron', 'linux', () => true)).toBeNull()
  })
})
