import { describe, expect, it } from 'vitest'
import { resolveTerminalInputHostPlatformEvidence } from '../terminal-input-host-platform'
import { resolveMacHostHomeEndInput } from './terminal-home-end'

const HOME = {
  type: 'keydown',
  key: 'Home',
  keyCode: 36,
  isComposing: false,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false
}
const END = { ...HOME, key: 'End', keyCode: 35 }

const MAC_HOST = {
  kittyKeyboardFlags: 0,
  compositionPending: false,
  getKnownHostPlatform: () => 'darwin' as const
}

describe('resolveMacHostHomeEndInput', () => {
  it('sends SS3 only for bare keys on a proven macOS host', () => {
    expect(resolveMacHostHomeEndInput(HOME, MAC_HOST)).toBe('\x1bOH')
    expect(resolveMacHostHomeEndInput(END, MAC_HOST)).toBe('\x1bOF')

    for (const platform of ['linux', 'win32', null] as const) {
      expect(
        resolveMacHostHomeEndInput(HOME, { ...MAC_HOST, getKnownHostPlatform: () => platform })
      ).toBeNull()
    }
    expect(resolveMacHostHomeEndInput(HOME, { ...MAC_HOST, kittyKeyboardFlags: 1 })).toBeNull()
    expect(resolveMacHostHomeEndInput(HOME, { ...MAC_HOST, compositionPending: true })).toBeNull()
    for (const override of [
      { type: 'keyup' },
      { key: 'PageUp' },
      { isComposing: true },
      { keyCode: 229 },
      { metaKey: true },
      { ctrlKey: true },
      { altKey: true },
      { shiftKey: true }
    ]) {
      expect(resolveMacHostHomeEndInput({ ...HOME, ...override }, MAC_HOST)).toBeNull()
    }
  })
})

describe('resolveTerminalInputHostPlatformEvidence', () => {
  const resolve = (transport: {
    getConnectionId: () => string | null
    getRuntimeEnvironmentId?: () => string
  }) =>
    resolveTerminalInputHostPlatformEvidence({
      clientPlatform: 'darwin',
      state: {
        repos: [],
        worktreesByRepo: {},
        detectedWorktreesByRepo: {},
        folderWorkspaces: [],
        projectGroups: [],
        settings: null,
        sshConnectionStates: new Map(),
        sshStateByEnvironment: new Map(),
        restoredRuntimeHostIdByWorkspaceSessionKey: {}
      },
      statuses: new Map(),
      worktreeId: 'wt-1',
      transport
    })

  it('never reports a macOS client as the platform of an unreported remote host', () => {
    expect(resolve({ getConnectionId: () => 'ssh-1' })).toEqual({
      known: null,
      effective: 'linux'
    })
    expect(
      resolve({ getConnectionId: () => null, getRuntimeEnvironmentId: () => 'env-1' })
    ).toEqual({ known: null, effective: 'darwin' })
    expect(resolve({ getConnectionId: () => null })).toEqual({
      known: 'darwin',
      effective: 'darwin'
    })
  })
})
