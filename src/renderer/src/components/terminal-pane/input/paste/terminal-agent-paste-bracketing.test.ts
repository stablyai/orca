import { describe, expect, it } from 'vitest'
import {
  isRemoteTerminalPasteBinding,
  resolveProtectedMultilinePasteOptionsForAgentEvidence
} from './terminal-agent-paste-bracketing'

describe('terminal agent paste bracketing', () => {
  it('treats SSH and remote-runtime bindings as replay-loss candidates', () => {
    expect(
      isRemoteTerminalPasteBinding({
        clientPlatform: 'darwin',
        hostPlatform: 'linux',
        connectionId: 'ssh-host',
        ptyId: null
      })
    ).toBe(true)
    expect(
      isRemoteTerminalPasteBinding({
        clientPlatform: 'linux',
        hostPlatform: 'linux',
        connectionId: 'ssh-host',
        ptyId: null
      })
    ).toBe(true)
    expect(
      isRemoteTerminalPasteBinding({
        clientPlatform: 'darwin',
        hostPlatform: 'darwin',
        connectionId: null,
        ptyId: 'remote:session-1'
      })
    ).toBe(true)
    expect(
      isRemoteTerminalPasteBinding({
        clientPlatform: 'darwin',
        hostPlatform: 'linux',
        connectionId: null,
        ptyId: null
      })
    ).toBe(true)
    expect(
      isRemoteTerminalPasteBinding({
        clientPlatform: 'darwin',
        hostPlatform: 'darwin',
        connectionId: null,
        ptyId: null
      })
    ).toBe(false)
  })

  it('forces multiline bracketed paste for macOS clients on remote shells without agents', () => {
    expect(
      resolveProtectedMultilinePasteOptionsForAgentEvidence({
        isWindowsClient: false,
        isRemoteTerminalBinding: true,
        hostPlatform: 'linux',
        foregroundAgent: null,
        entry: undefined
      })
    ).toEqual({ forceBracketedPasteForMultiline: true })
  })

  it('keeps local macOS shells on native bracketed-paste state', () => {
    expect(
      resolveProtectedMultilinePasteOptionsForAgentEvidence({
        isWindowsClient: false,
        isRemoteTerminalBinding: false,
        hostPlatform: 'darwin',
        foregroundAgent: null,
        entry: undefined
      })
    ).toBeUndefined()
  })
})
