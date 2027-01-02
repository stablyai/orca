import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseArgs as parseOrcadArgs } from './orcad-command-arguments'
import { normalizeServeModeArgv } from '../../startup/serve-launch/serve-mode-argv'
import { getServeOptions } from '../../startup/serve-launch/serve-options'
import { disableServeBrowserSidecarIfOff } from '../../startup/serve-launch/serve-browser-sidecar-policy'
import { installElectronBrowserCommands } from '../../host/electron-browser-commands'
import * as browserHubLoader from '../../browser/hub/browser-hub-loader'
import type { RuntimeBrowserCommandHost } from '../../runtime/browser/commands/browser-command-contracts'
import {
  browserUnavailableError,
  createRuntimeBrowserCommands,
  runtimeBrowserCommandsFactoryIsAvailable,
  runtimeBrowserUnavailableCause,
  setRuntimeBrowserCommandsFactory,
  setRuntimeBrowserUnavailableCause
} from '../../runtime/browser/installation/runtime-browser-commands-factory'

afterEach(() => {
  vi.restoreAllMocks()
  setRuntimeBrowserCommandsFactory(null)
  setRuntimeBrowserUnavailableCause(null)
})

describe('orcad and Electron serve browser-sidecar argument parsing', () => {
  it('parses and validates --no-browser and --browser-sidecar in orcad CLI args', () => {
    expect(parseOrcadArgs(['--no-browser']).browserSidecar).toBe('off')
    expect(parseOrcadArgs(['--browser-sidecar', 'eager']).browserSidecar).toBe('eager')
    expect(parseOrcadArgs(['--browser-sidecar', 'on-demand']).browserSidecar).toBe('on-demand')
    expect(() => parseOrcadArgs(['--no-browser', '--browser-sidecar', 'eager'])).toThrow(
      /--no-browser.*--browser-sidecar/
    )
    expect(() => parseOrcadArgs(['--browser-sidecar', 'bogus'])).toThrow(/on-demand.*eager.*off/)
    expect(() => parseOrcadArgs(['--browser-sidecar'])).toThrow(/--browser-sidecar/)
  })

  it('normalizes and validates --no-browser and --browser-sidecar in Electron serve launch', () => {
    const normalizedNoBrowser = normalizeServeModeArgv(['orca', 'serve', '--no-browser'])
    expect(normalizedNoBrowser).toContain('--serve-no-browser')
    expect(getServeOptions(normalizedNoBrowser).browserSidecar).toBe('off')

    const normalizedEager = normalizeServeModeArgv(['orca', 'serve', '--browser-sidecar', 'eager'])
    expect(normalizedEager).toEqual(['orca', '--serve', '--serve-browser-sidecar', 'eager'])
    expect(getServeOptions(normalizedEager).browserSidecar).toBe('eager')
    expect(() =>
      getServeOptions(['--serve', '--no-browser', '--browser-sidecar', 'eager'])
    ).toThrow(/--no-browser.*--browser-sidecar/)
  })

  it('clears the preflight Electron browser factory when --serve disables browser mode so disabled cause surfaces and retained proxies do not load browser hub', async () => {
    const loadHubSpy = vi
      .spyOn(browserHubLoader, 'loadBrowserHub')
      .mockRejectedValue(new Error('unexpected browser hub load'))

    installElectronBrowserCommands()
    expect(runtimeBrowserCommandsFactoryIsAvailable()).toBe(true)

    // Retain the lazy proxy built before launchServeMode runs (mirroring RuntimeEdgeCommandController).
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test only verifies disabled gate fires before hub/host access.
    const minimalHost = {} as unknown as RuntimeBrowserCommandHost
    const retainedBrowser = createRuntimeBrowserCommands(minimalHost)

    // Without clearing the factory, runtimeBrowserUnavailableCause would report desktop_window_unavailable.
    expect(disableServeBrowserSidecarIfOff('off', false, {})).toBe(true)
    expect(runtimeBrowserCommandsFactoryIsAvailable()).toBe(false)
    expect(runtimeBrowserUnavailableCause()).toEqual({ reason: 'disabled' })
    expect(browserUnavailableError().message).toContain('Browser sidecar is disabled')

    // Calling browser.profileList (or any command) on the already-retained proxy must fail with disabled BEFORE loading browser hub.
    await expect(retainedBrowser.browserProfileList()).rejects.toMatchObject({
      code: 'browser_unavailable',
      message: expect.stringContaining('Browser sidecar is disabled')
    })
    expect(loadHubSpy).not.toHaveBeenCalled()

    // Launched as orcad's browser sidecar or with non-off mode must keep the Electron factory installed.
    installElectronBrowserCommands()
    expect(disableServeBrowserSidecarIfOff('off', true, {})).toBe(false)
    expect(runtimeBrowserCommandsFactoryIsAvailable()).toBe(true)
    expect(disableServeBrowserSidecarIfOff('on-demand', false, {})).toBe(false)
    expect(runtimeBrowserCommandsFactoryIsAvailable()).toBe(true)
  })
})
