import { describe, expect, it } from 'vitest'
import {
  resolveDesktopTerminalEnvironmentTargets,
  toDesktopWindowTabId
} from '@/lib/workspace/activation/open-terminal-link'
import { resolveDesktopClientFocusEnvironmentId } from './terminal-client-focus-answer'

describe('desktop terminal link and client-focus environment resolution', () => {
  const environments = [
    { id: 'env-build', name: 'Build Server', runtimeId: 'rt-build' },
    { id: 'env-dev', name: 'Dev Box', runtimeId: 'rt-dev' }
  ]

  it('resolves link environment scopes for bare, local, and named paired servers', () => {
    expect(resolveDesktopTerminalEnvironmentTargets(null, 'env-build', environments)).toEqual({
      kind: 'targets',
      environmentIds: ['env-build']
    })
    expect(resolveDesktopTerminalEnvironmentTargets('local', 'env-build', environments)).toEqual({
      kind: 'targets',
      environmentIds: ['env-build', null]
    })
    expect(resolveDesktopTerminalEnvironmentTargets('local', null, environments)).toEqual({
      kind: 'targets',
      environmentIds: [null]
    })
    expect(resolveDesktopTerminalEnvironmentTargets('Dev Box', 'env-build', environments)).toEqual({
      kind: 'targets',
      environmentIds: ['env-dev']
    })
    expect(resolveDesktopTerminalEnvironmentTargets('unknown', 'env-build', environments)).toEqual({
      kind: 'missing'
    })
  })

  it('resolves --on-client focus requests targeting origin, local desktop, or another paired server', () => {
    expect(resolveDesktopClientFocusEnvironmentId('env-build', {}, environments, 'rt-mac')).toBe(
      'env-build'
    )
    expect(
      resolveDesktopClientFocusEnvironmentId(
        'env-build',
        { targetRuntimeId: 'rt-mac', environmentName: 'MacBook' },
        environments,
        'rt-mac'
      )
    ).toBeNull()
    expect(
      resolveDesktopClientFocusEnvironmentId(
        'env-build',
        { targetRuntimeId: 'rt-dev', environmentName: 'Dev Box' },
        environments,
        'rt-mac'
      )
    ).toBe('env-dev')
    expect(
      resolveDesktopClientFocusEnvironmentId(
        'env-build',
        { targetRuntimeId: 'rt-unknown', environmentName: 'Unpaired' },
        environments,
        'rt-mac'
      )
    ).toBeUndefined()
  })

  it('prefixes paired-server tab ids once without double-prefixing or altering local ids', () => {
    expect(toDesktopWindowTabId('tab-1', null)).toBe('tab-1')
    expect(toDesktopWindowTabId('tab-1', 'env-build')).toBe('web-terminal-tab-1')
    expect(toDesktopWindowTabId('web-terminal-tab-1', 'env-build')).toBe('web-terminal-tab-1')
  })
})
