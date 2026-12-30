import { expect, it } from 'vitest'
import type { PtyProviderBufferSnapshot } from '../../../providers/pty/provider-contract'
import type { ProviderTerminalBuffers } from './provider-terminal-buffers'
import { TerminalScreens, type TerminalScreensHost } from './terminal-screens'

it('keeps a replaced process its own late frame when the old capture settles', async () => {
  let generation = 1
  const host: TerminalScreensHost = {
    getModel: () => undefined,
    prefersProvider: () => true,
    isHydrating: () => false,
    getTrackedMode: () => undefined,
    getLifecycleGeneration: () => generation,
    isCurrentGeneration: (_ptyId, candidate) => candidate === generation,
    getOutputSequence: () => 0,
    getSize: () => null
  }
  const settles: ((snapshot: PtyProviderBufferSnapshot | null) => void)[] = []
  const buffers: Pick<ProviderTerminalBuffers, 'await' | 'sawLiveModeSwitch'> = {
    await: async () => ({
      snapshot: null,
      late: new Promise<PtyProviderBufferSnapshot | null>((resolve) => settles.push(resolve))
    }),
    sawLiveModeSwitch: () => false
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a provider capture reads only await and sawLiveModeSwitch
  const screens = new TerminalScreens(host, buffers as ProviderTerminalBuffers)
  expect(await screens.captureProviderFrame('pty-1')).toBeNull()
  // The process is replaced while the first capture is still out.
  screens.forgetProviderFrame('pty-1')
  generation = 2
  expect(await screens.captureProviderFrame('pty-1')).toBeNull()
  const replacement = screens.lateProviderFrame('pty-1')
  settles[0](null)
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(screens.lateProviderFrame('pty-1')).toBe(replacement)
  settles[1](null)
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(screens.lateProviderFrame('pty-1')).toBeUndefined()
})
