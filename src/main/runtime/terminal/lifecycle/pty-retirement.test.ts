import { expect, it } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'

class TerminalRuntime extends OrcaRuntimeService {
  pruneWithoutExit(id: string) {
    this.recordPtyWorktree(id, 'folder:demo', { connected: false })
    this.getOrCreateHeadlessTerminal(id)
    this.dropDisconnectedPtyRecord(id)
    return {
      emulator: this.headlessTerminals.has(id),
      generation: this.ptyLifecycleGenerationById.has(id),
      statusFloor: this.agentPromptExplicitStatusFloorByPtyId.has(id)
    }
  }

  capture(id: string) {
    return this.captureProviderVisibleState(id)
  }

  hasRetry(id: string) {
    return this.providerVisibleRetryAtByPtyId.has(id)
  }
}

it('releases the terminal model and process state when inventory prunes a PTY without an exit', () => {
  const runtime = new TerminalRuntime()
  expect(runtime.pruneWithoutExit('old')).toEqual({
    emulator: false,
    generation: false,
    statusFloor: false
  })
})

it('only a failed capture from the current process can schedule a screen retry', async () => {
  const runtime = new TerminalRuntime()
  const reply = Promise.withResolvers<null>()
  runtime.setPtyController({
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null,
    serializeProviderBuffer: () => reply.promise
  })

  const pending = runtime.capture('reused')
  await runtime.onPtyExit('reused', 0)
  reply.resolve(null)
  await pending
  expect(runtime.hasRetry('reused')).toBe(false)

  await runtime.capture('reused')
  expect(runtime.hasRetry('reused')).toBe(true)
})
