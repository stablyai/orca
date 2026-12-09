import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'
import { createInstalledBrowserLauncher } from './installed-browser-launch'
import type { LaunchableInstalledBrowser } from './launchable-installed-browser'

const ASIDE: LaunchableInstalledBrowser = {
  id: 'windows:Aside',
  name: 'Aside',
  program: 'C:\\Program Files\\Aside\\Application\\Aside.exe',
  argsFor: (url) => [url]
}

function fakeChild(event: 'spawn' | 'error'): EventEmitter & { unref: () => void } {
  const child = Object.assign(new EventEmitter(), { unref: () => undefined })
  queueMicrotask(() => child.emit(event, event === 'error' ? new Error('ENOENT') : undefined))
  return child
}

function launcherWith(outcome: 'spawn' | 'error' = 'spawn') {
  const launches: { program: string; args: string[] }[] = []
  const launcher = createInstalledBrowserLauncher(
    async () => [ASIDE],
    (program, args) => {
      launches.push({ program, args })
      return fakeChild(outcome)
    }
  )
  return { launcher, launches }
}

describe('installed browser launcher', () => {
  it.each(['javascript:alert(1)', 'file:///C:/Windows/win.ini', 'mailto:a@b.c', 'not a url', 42])(
    'refuses %s without starting a process',
    async (url) => {
      const { launcher, launches } = launcherWith()
      await expect(launcher.open(ASIDE.id, url)).resolves.toEqual({
        ok: false,
        reason: 'invalid-url'
      })
      expect(launches).toEqual([])
    }
  )

  it('refuses an id that detection did not report, even a path to a real program', async () => {
    const { launcher, launches } = launcherWith()
    await expect(
      launcher.open('C:\\Windows\\System32\\cmd.exe', 'https://a.test/')
    ).resolves.toEqual({ ok: false, reason: 'not-installed' })
    expect(launches).toEqual([])
  })

  it('starts the detected program with the normalized URL as its own argument', async () => {
    const { launcher, launches } = launcherWith()
    await expect(launcher.open(ASIDE.id, 'https://Example.com/a b?q="x"')).resolves.toEqual({
      ok: true
    })
    expect(launches).toEqual([
      { program: ASIDE.program, args: ['https://example.com/a%20b?q=%22x%22'] }
    ])
  })

  it('reports a program that fails to start', async () => {
    const { launcher } = launcherWith('error')
    await expect(launcher.open(ASIDE.id, 'http://localhost:3000/')).resolves.toEqual({
      ok: false,
      reason: 'launch-failed'
    })
  })

  it('lists detected browsers without their programs', async () => {
    const { launcher } = launcherWith()
    await expect(launcher.list()).resolves.toEqual([{ id: 'windows:Aside', name: 'Aside' }])
  })
})
