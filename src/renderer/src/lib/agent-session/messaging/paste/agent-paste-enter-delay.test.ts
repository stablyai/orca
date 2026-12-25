import { beforeEach, describe, expect, it, vi } from 'vitest'
import { resolvePasteIngestHostPlatform } from './agent-paste-enter-delay'
import { remotePtyOwnerMachineForPtyId } from '@/components/terminal-pane/pty-transport/host-ownership/pty-owner-machine-platform'
import { toAppSshPtyId } from '../../../../../../shared/remote-runtime/ssh/ssh-pty-id'

type PasteIngestMocks = {
  rendererPlatform: NodeJS.Platform
  sshConnectionStates: Map<string, { remotePlatform?: NodeJS.Platform }>
}

const mocks = vi.hoisted((): PasteIngestMocks => ({
  rendererPlatform: 'darwin',
  sshConnectionStates: new Map()
}))

vi.mock('@/app-shell/platform/renderer-app-platform', () => ({
  getRendererAppPlatform: () => mocks.rendererPlatform
}))

vi.mock('@/store/index', () => ({
  useAppStore: {
    getState: () => ({
      sshConnectionStates: mocks.sshConnectionStates,
      sshStateByEnvironment: new Map()
    })
  }
}))

vi.mock('@/store/slices/runtime-status/views/runtime-status-owner', () => ({
  readRuntimeStatuses: () => new Map(),
  runtimeHostStatusEntry: () => undefined
}))

const sshOwnerMachine = remotePtyOwnerMachineForPtyId(toAppSshPtyId('box', 'pty-1'))

beforeEach(() => {
  mocks.sshConnectionStates.clear()
})

describe('resolvePasteIngestHostPlatform', () => {
  it('uses a Linux SSH target from a Windows desktop', () => {
    mocks.rendererPlatform = 'win32'
    mocks.sshConnectionStates.set('box', { remotePlatform: 'linux' })
    expect(resolvePasteIngestHostPlatform(sshOwnerMachine)).toBe('linux')
  })

  it('uses a Windows SSH target from a macOS desktop', () => {
    mocks.rendererPlatform = 'darwin'
    mocks.sshConnectionStates.set('box', { remotePlatform: 'win32' })
    expect(resolvePasteIngestHostPlatform(sshOwnerMachine)).toBe('win32')
  })

  it('uses this desktop for a local PTY', () => {
    mocks.rendererPlatform = 'win32'
    expect(resolvePasteIngestHostPlatform(remotePtyOwnerMachineForPtyId('pty-local-1'))).toBe(
      'win32'
    )
  })
})
