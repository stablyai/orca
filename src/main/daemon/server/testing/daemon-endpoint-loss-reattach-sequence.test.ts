import '../../pty-subprocess/testing/mock-descendant-sweep'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { seedAttachedRuntimeTerminal } from '../../../ipc/pty/runtime/seed-attached-runtime-terminal'
import { DaemonServer } from '../daemon-server'
import { DaemonPtyAdapter } from '../../providers/adapter/daemon-pty-adapter'
import { getDaemonSocketPath } from '../../launch/daemon-spawner'
import type { SubprocessHandle } from '../../sessions/session-subprocess-handle'
import { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import { completePaneAdoption } from '../../../ipc/pty/pane/complete-pane-adoption'
import { clearProviderPtyState } from '../../../ipc/pty/provider/state-cleanup'
import { setPtyHostBindings } from '../../../runtime/terminal/pty/pty-host-bindings'

type ControllableSubprocess = {
  handle: SubprocessHandle
  emitOutput: (data: string) => void
}

type PublishedChunk = {
  data: string
  seq: number
  rawLength: number
}

function createControllableSubprocess(): ControllableSubprocess {
  let onDataCb: ((data: string) => void) | null = null
  let onExitCb: ((code: number) => void) | null = null
  const exit = (): void => onExitCb?.(0)
  return {
    handle: {
      pid: 45101,
      getForegroundProcess: () => null,
      write() {},
      resize() {},
      kill: exit,
      terminateOwnedTree: () => 'unavailable' as const,
      forceKill: exit,
      signal() {},
      onData(cb) {
        onDataCb = cb
      },
      onExit(cb) {
        onExitCb = cb
      },
      dispose() {}
    },
    emitOutput(data: string) {
      onDataCb?.(data)
    }
  }
}

/** Models renderer baseline reconciliation (deferred-cold-restore-and-snapshot.ts + hidden-output-restore-chunk.ts). */
function filterChunksAfterSnapshotBaseline(
  snapshot: { seq?: number; pendingDeliveryStartSeq?: number },
  chunks: readonly PublishedChunk[]
): string {
  const baselineSeq = typeof snapshot.seq === 'number' ? snapshot.seq : null
  const windowStartSeq =
    baselineSeq !== null && typeof snapshot.pendingDeliveryStartSeq === 'number'
      ? Math.min(snapshot.pendingDeliveryStartSeq, baselineSeq)
      : null
  const activeBaseline =
    baselineSeq !== null && (windowStartSeq === null || windowStartSeq < baselineSeq)
      ? baselineSeq
      : null
  const delivered: string[] = []
  for (const chunk of chunks) {
    if (activeBaseline === null) {
      delivered.push(chunk.data)
      continue
    }
    if (windowStartSeq !== null && chunk.seq <= windowStartSeq) {
      delivered.push(chunk.data)
      continue
    }
    const startSeq = chunk.seq - chunk.rawLength
    if (chunk.seq <= activeBaseline) {
      continue
    }
    if (startSeq >= activeBaseline) {
      delivered.push(chunk.data)
      continue
    }
    delivered.push(chunk.data.slice(activeBaseline - startSeq))
  }
  return delivered.join('')
}

type DaemonServerWithConnections = {
  connections: {
    values: () => IterableIterator<{
      controlSocket: { destroy: () => void }
      streamSocket: { destroy: () => void } | null
    }>
  }
}

function asServerWithConnections(server: unknown): DaemonServerWithConnections {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test accesses DaemonServer's private connections registry to inject a transport drop.
  return server as DaemonServerWithConnections
}

function destroyActiveDaemonSockets(server: DaemonServer, kind: 'stream' | 'control'): void {
  for (const client of asServerWithConnections(server).connections.values()) {
    if (kind === 'stream') {
      client.streamSocket?.destroy()
    } else {
      client.controlSocket.destroy()
    }
  }
}

describe.skipIf(process.platform === 'win32')(
  'daemon endpoint-loss reattach sequence reconciliation (STA-23517)',
  () => {
    let dir: string
    let server: DaemonServer
    let adapter: DaemonPtyAdapter
    let runtime: OrcaRuntimeService
    let sub: ControllableSubprocess
    let outputTimestamp = 0
    const ptyId = 'pty-sta-23517'
    const worktreeId = 'repo-1::/workspace'
    const tabId = 'tab-sta-23517'
    const leafId = '11111111-1111-4111-8111-111111111111'

    // Held payloads model frames still in flight to main.
    let heldOutput: { data: string; release: () => void }[] | null = null

    function bindAdapterOutput(receivedChunks: PublishedChunk[], onLoss?: () => void): void {
      adapter.onData((payload) => {
        if (heldOutput) {
          heldOutput.push({ data: payload.data, release: () => deliver(payload) })
          return
        }
        deliver(payload)
      })
      const deliver = (payload: Parameters<Parameters<typeof adapter.onData>[0]>[0]): void => {
        const rawLength = payload.sequenceChars ?? payload.data.length
        const seq = runtime.parts.ingestion.onPtyData(
          payload.id,
          payload.data,
          ++outputTimestamp,
          rawLength,
          payload.transformed
        )
        receivedChunks.push({ data: payload.data, seq, rawLength })
      }
      if (onLoss) {
        adapter.onWriteUnavailable((payload) => {
          onLoss()
          runtime.parts.recovery.notePtyEndpointLoss(payload.id, payload.lostConnection)
        })
      }
    }

    beforeEach(async () => {
      outputTimestamp = 0
      heldOutput = null
      dir = mkdtempSync(join(tmpdir(), 'sta-23517-'))
      const socketPath = getDaemonSocketPath(dir)
      const tokenPath = join(dir, 'daemon.token')
      sub = createControllableSubprocess()
      server = new DaemonServer({
        socketPath,
        tokenPath,
        spawnSubprocess: () => sub.handle,
        hostTerminalLedgerDir: join(dir, 'terminals')
      })
      await server.start()

      adapter = new DaemonPtyAdapter({
        socketPath,
        tokenPath,
        respawn: async () => {}
      })
      runtime = new OrcaRuntimeService()
      runtime.parts.ptyHost.setPtyController({
        write: (id, data) => adapter.write(id, data),
        kill: () => true,
        getForegroundProcess: (id) => adapter.getForegroundProcess(id),
        getSize: () => ({ cols: 80, rows: 24 }),
        hasPty: (id) => adapter.hasPty(id),
        serializeProviderBuffer: (id, opts) => adapter.getBufferSnapshot(id, opts)
      })
    })

    afterEach(async () => {
      vi.restoreAllMocks()
      setPtyHostBindings({})
      clearProviderPtyState(ptyId, { exitProven: true })
      await runtime.parts.exits.onPtyExit(ptyId, 0)
      adapter.dispose()
      await server.shutdown()
      rmSync(dir, { recursive: true, force: true })
    })

    async function restartDuringOutput(
      reject = false,
      [initial, before, during] = ['draft\r\n\x1b[3;', '1Hone\x1b[6n', 'two\x1b[6n']
    ) {
      const options = {
        socketPath: getDaemonSocketPath(dir),
        tokenPath: join(dir, 'daemon.token'),
        historyPath: join(dir, 'history'),
        respawn: async () => {}
      }
      adapter.dispose()
      adapter = new DaemonPtyAdapter(options)
      await adapter.spawn({ sessionId: ptyId, cols: 80, rows: 24 })
      sub.emitOutput(initial)
      await adapter.disconnectOnly()
      adapter = new DaemonPtyAdapter(options)
      const chunks: PublishedChunk[] = []
      bindAdapterOutput(chunks)
      adapter.onBackgroundStreamEvent((event) => {
        if (event.kind === 'attachScreen') {
          runtime.parts.screens.headlessSeeds.noteAttachScreen(event.id, event.screen)
        }
      })
      const client = adapter.getProviderProcessClient()!
      const request = client.request.bind(client)
      // Wait on the wire, since delivery to main may wait for the attach answer.
      const print = async (data: string) => {
        const arrived = Promise.withResolvers<void>()
        const off = client.onEvent((event) => {
          if (typeof event === 'object' && event && 'event' in event && event.event === 'data') {
            arrived.resolve()
          }
        })
        sub.emitOutput(data)
        await arrived.promise
        off()
      }
      let beforeReply = true
      let duringOverlay = false
      vi.spyOn(client, 'request').mockImplementation(async (...args) => {
        if (args[0] === 'takePendingOutput' && duringOverlay) {
          duringOverlay = false
          await print(during)
        }
        const reply = await request(...args)
        if (args[0] === 'createOrAttach' && beforeReply) {
          beforeReply = false
          duringOverlay = true
          await print(before)
          if (reject) {
            throw new Error('attach refused')
          }
        }
        return reply
      })
      return chunks
    }

    async function attachMain() {
      const result = await adapter.attach(ptyId)
      runtime.parts.screens.synchronizePtyOutputSequenceFromProvider(
        ptyId,
        result.providerSequence!,
        0
      )
      seedAttachedRuntimeTerminal(runtime, result, undefined)
      return result
    }

    it.each([false, true])(
      'restores a printing terminal before answering queries (concurrent pane %s)',
      async (pane) => {
        await restartDuringOutput()
        const replies: string[] = []
        vi.spyOn(runtime.parts.views, 'shouldAnswerQueriesForLiveChunk').mockReturnValue(true)
        vi.spyOn(runtime.parts.ptyHost.ptyController!, 'write').mockImplementation((_, data) => {
          replies.push(data)
          return true
        })
        const [, adoption] = await Promise.all([attachMain(), pane && adoptPane(adapter)])
        if (pane) {
          expect(adoption).toBeTruthy()
        }
        const { screens } = runtime.parts
        const model = screens.headlessTerminals.get(ptyId)!
        await model.writeChain
        expect(
          model.emulator
            .getVisibleLines()
            .slice(0, 3)
            .map((line) => line.trimEnd())
        ).toEqual(['draft', '', 'onetwo'])
        expect(replies).toEqual(['\x1b[3;4R', '\x1b[3;7R'])
        expect(screens.terminalScreens.caughtUpModel(ptyId)).toBe(model)
      }
    )

    it.each([false, true])(
      'keeps the attach frame with its parser tail (delayed output %s)',
      async (delayed) => {
        await restartDuringOutput(false, ['Keep draft\r\n\x1b[2', 'K\r', '\x1b[H\x1b[6n'])
        const replies: string[] = []
        vi.spyOn(runtime.parts.views, 'shouldAnswerQueriesForLiveChunk').mockReturnValue(true)
        vi.spyOn(runtime.parts.ptyHost.ptyController!, 'write').mockImplementation((_, data) => {
          replies.push(data)
          return true
        })
        if (delayed) {
          heldOutput = []
        }
        const result = await attachMain()
        heldOutput?.forEach(({ release }) => release())
        const { screens } = runtime.parts
        const model = screens.headlessTerminals.get(ptyId)!
        await model.writeChain
        expect(model.emulator.getVisibleLines()[0].trimEnd()).toBe('Keep draft')
        expect(replies).toEqual(['\x1b[1;1R'])
        expect(result.providerSequence).toMatchObject({ value: 15, snapshotValue: 24 })
        expect(model.outputSequence).toBe(24)
        expect(screens.terminalScreens.caughtUpModel(ptyId)).toBe(model)
      }
    )

    it('never trusts released output without its history when an overflowing attach fails', async () => {
      await restartDuringOutput(true, ['old draft', `${'\x07'.repeat(66_000)}new`, ''])
      await expect(adapter.attach(ptyId)).rejects.toThrow('attach refused')
      const { screens } = runtime.parts
      const model = screens.headlessTerminals.get(ptyId)!
      await model.writeChain
      expect(model.emulator.getVisibleLines()[0].trimEnd()).toBe('new')
      expect(screens.terminalScreens.wholeModel(ptyId)).toBeNull()
      expect(screens.trustedScreens.read(ptyId)).toBeNull()
      expect(screens.prefersProviderSnapshot(ptyId)).toBe(true)
      screens.headlessTerminalRecovery.replaceFromRendererSnapshot(ptyId, {
        data: 'old draftnew',
        cols: 80,
        rows: 24
      })
      await screens.headlessTerminals.get(ptyId)!.writeChain
      expect(screens.trustedScreens.read(ptyId)?.lines[0].trimEnd()).toBe('old draftnew')
    })

    it('does not hold mail for a partial screen without a pending attach', async () => {
      const { ingestion, screens } = runtime.parts
      ingestion.onPtyData(ptyId, 'suffix', 1)
      screens.synchronizePtyOutputSequenceFromProvider(ptyId, { generation: 'continued', value: 8 })
      await screens.headlessTerminals.get(ptyId)!.writeChain
      expect(screens.prefersProviderSnapshot(ptyId)).toBe(true)
      expect(screens.isHydrating(ptyId)).toBe(false)
    })

    it('waits for output covered by the attach answer before trusting the screen', async () => {
      await restartDuringOutput(false, ['prompt ', 'new ', 'draft'])
      heldOutput = []
      const result = await attachMain()
      expect(result.providerSequence).toMatchObject({ value: 7, snapshotValue: 16 })
      const { screens } = runtime.parts
      const model = screens.headlessTerminals.get(ptyId)!
      await model.writeChain
      expect(screens.terminalScreens.wholeModel(ptyId)).toBeNull()
      expect(screens.trustedScreens.read(ptyId)).toBeNull()
      heldOutput.forEach(({ release }) => release())
      await model.writeChain
      expect(screens.trustedScreens.read(ptyId)?.lines[0].trimEnd()).toBe('prompt new draft')
    })

    it('delivers output once even when the attach rejects', async () => {
      const chunks = await restartDuringOutput(true)
      await expect(adapter.attach(ptyId)).rejects.toThrow('attach refused')
      sub.emitOutput('after')
      await expect.poll(() => chunks.map((c) => c.data)).toEqual(['1Hone\x1b[6n', 'after'])
    })

    it('re-anchors provider offset on completePaneAdoption after consecutive socket drops so post-snapshot output is never dropped', async () => {
      const receivedChunks: PublishedChunk[] = []
      let writeUnavailableCount = 0
      bindAdapterOutput(receivedChunks, () => {
        writeUnavailableCount++
      })

      const initial = await adapter.spawn({ sessionId: ptyId, cols: 80, rows: 24 })
      runtime.parts.screens.synchronizePtyOutputSequenceFromProvider(
        ptyId,
        initial.providerSequence!,
        0
      )

      sub.emitOutput('hello-initial\r\n') // 15 chars
      await expect.poll(() => runtime.parts.output.getPtyOutputSequence(ptyId)).toBe(15)

      destroyActiveDaemonSockets(server, 'stream')
      await expect.poll(() => writeUnavailableCount).toBe(1)

      const detachedText = 'DETACHED_OUTPUT_WHILE_OFF' // 25 chars -> daemon seq 40, main seq 15
      sub.emitOutput(detachedText)
      expect(runtime.parts.output.getPtyOutputSequence(ptyId)).toBe(15)

      const adopted = await completePaneAdoption({
        runtime,
        store: undefined,
        provider: adapter,
        connectionId: null,
        spawnOptions: { cols: 80, rows: 24 },
        owner: { tabId, leafId, ptyId },
        worktreeId
      })

      expect(adopted).not.toBeNull()
      expect(adopted!.result.isReattach).toBe(true)
      expect(adopted!.result.snapshot).toContain(detachedText)
      expect(runtime.parts.output.getPtyOutputSequence(ptyId)).toBe(15)
      expect(adopted!.result.snapshotSeq).toBe(15)

      receivedChunks.length = 0
      const newChunk1 = 'NEW_PROMPT_12345' // 16 chars
      const newChunk2 = 'AFTER_CROSSING_BOUNDARY' // 23 chars
      sub.emitOutput(newChunk1)
      await expect.poll(() => runtime.parts.output.getPtyOutputSequence(ptyId)).toBe(31)
      sub.emitOutput(newChunk2)
      await expect.poll(() => runtime.parts.output.getPtyOutputSequence(ptyId)).toBe(54)

      expect(
        filterChunksAfterSnapshotBaseline({ seq: adopted!.result.snapshotSeq }, receivedChunks)
      ).toBe(newChunk1 + newChunk2)

      // A second socket drop in a row re-arms the flag and re-anchors again without dropping new output.
      destroyActiveDaemonSockets(server, 'control')
      await expect.poll(() => writeUnavailableCount).toBe(2)

      const secondDetachedText = 'SECOND_LOSS_DETACHED' // 20 chars -> daemon seq 99, main seq 54
      sub.emitOutput(secondDetachedText)
      expect(runtime.parts.output.getPtyOutputSequence(ptyId)).toBe(54)

      const secondAdopted = await completePaneAdoption({
        runtime,
        store: undefined,
        provider: adapter,
        connectionId: null,
        spawnOptions: { cols: 80, rows: 24 },
        owner: { tabId, leafId, ptyId },
        worktreeId
      })
      expect(secondAdopted?.result.snapshot).toContain(secondDetachedText)
      expect(secondAdopted?.result.snapshotSeq).toBe(54)

      receivedChunks.length = 0
      const postSecondLoss = 'AFTER_SECOND_RECOVERY' // 21 chars
      sub.emitOutput(postSecondLoss)
      await expect.poll(() => runtime.parts.output.getPtyOutputSequence(ptyId)).toBe(75)
      expect(
        filterChunksAfterSnapshotBaseline(
          { seq: secondAdopted?.result.snapshotSeq },
          receivedChunks
        )
      ).toBe(postSecondLoss)

      // Subsequent normal warm reattach stays aligned with the re-anchored offset.
      const reattachedAgain = await completePaneAdoption({
        runtime,
        store: undefined,
        provider: adapter,
        connectionId: null,
        spawnOptions: { cols: 80, rows: 24 },
        owner: { tabId, leafId, ptyId },
        worktreeId
      })
      expect(reattachedAgain?.result.snapshotSeq).toBe(75)
    })

    /** Spawns the session with 15 chars main has seen; returns the endpoint-loss count. */
    async function spawnWithInitialOutput(receivedChunks: PublishedChunk[]): Promise<() => number> {
      let writeUnavailableCount = 0
      bindAdapterOutput(receivedChunks, () => {
        writeUnavailableCount++
      })
      const initial = await adapter.spawn({ sessionId: ptyId, cols: 80, rows: 24 })
      runtime.parts.screens.synchronizePtyOutputSequenceFromProvider(
        ptyId,
        initial.providerSequence!,
        0
      )
      sub.emitOutput('hello-initial\r\n') // 15 chars
      await expect.poll(() => runtime.parts.output.getPtyOutputSequence(ptyId)).toBe(15)
      return () => writeUnavailableCount
    }

    function adoptPane(provider: IPtyProvider) {
      return completePaneAdoption({
        runtime,
        store: undefined,
        provider,
        connectionId: null,
        spawnOptions: { cols: 80, rows: 24 },
        owner: { tabId, leafId, ptyId },
        worktreeId
      })
    }

    /** Runs `before`, the real attach (snapshot capture), then `after`, all inside one adoption. */
    function providerWithAttachWindow(
      before: () => Promise<void>,
      after: () => Promise<void>
    ): IPtyProvider {
      const provider = {
        spawn: async (opts: Parameters<typeof adapter.spawn>[0]) => {
          await before()
          const result = await adapter.spawn(opts)
          await after()
          return result
        }
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: completePaneAdoption only invokes provider.spawn during attach.
      return provider as unknown as IPtyProvider
    }

    it('anchors at the pending loss, not a newer loss that dropped the attach after its snapshot', async () => {
      const receivedChunks: PublishedChunk[] = []
      const lossCount = await spawnWithInitialOutput(receivedChunks)

      destroyActiveDaemonSockets(server, 'stream')
      await expect.poll(lossCount).toBe(1)
      sub.emitOutput('DETACHED_BEFORE_ATTACH_20') // 25 chars -> daemon 40, main 15

      const postCapture = 'POST_SNAP!' // 10 chars on the new stream -> main 25
      const secondDetached = 'SECOND_DROP_DETACHED' // 20 chars -> daemon 70, main 25
      const adopted = await adoptPane(
        providerWithAttachWindow(
          async () => {},
          async () => {
            receivedChunks.length = 0
            sub.emitOutput(postCapture)
            await expect.poll(() => runtime.parts.output.getPtyOutputSequence(ptyId)).toBe(25)
            destroyActiveDaemonSockets(server, 'stream')
            await expect.poll(lossCount).toBe(2)
            sub.emitOutput(secondDetached)
          }
        )
      )

      expect(adopted?.result.snapshotSeq).toBe(15)
      expect(
        filterChunksAfterSnapshotBaseline({ seq: adopted?.result.snapshotSeq }, receivedChunks)
      ).toBe(postCapture)

      // The second loss stays pending, so the re-attach it forces re-anchors past its detached output.
      const recovered = await adoptPane(adapter)
      expect(recovered?.result.snapshot).toContain(secondDetached)
      expect(recovered?.result.snapshotSeq).toBe(25)
      receivedChunks.length = 0
      const afterRecovery = 'AFTER_SECOND_RECOVERY' // 21 chars
      sub.emitOutput(afterRecovery)
      await expect.poll(() => runtime.parts.output.getPtyOutputSequence(ptyId)).toBe(46)
      expect(
        filterChunksAfterSnapshotBaseline({ seq: recovered?.result.snapshotSeq }, receivedChunks)
      ).toBe(afterRecovery)
    })

    it('anchors at the first of two drops in one attach window and keeps the later drop pending', async () => {
      const receivedChunks: PublishedChunk[] = []
      const lossCount = await spawnWithInitialOutput(receivedChunks)

      const postCapture = 'POST_SNAP!' // 10 chars
      const largeDetached = 'x'.repeat(50_000)
      const adopted = await adoptPane(
        providerWithAttachWindow(
          async () => {
            // Live bytes on the old stream precede the first drop and land in the snapshot.
            sub.emitOutput('LIVE_BYTES') // main 25
            await expect.poll(() => runtime.parts.output.getPtyOutputSequence(ptyId)).toBe(25)
            destroyActiveDaemonSockets(server, 'stream')
            await expect.poll(lossCount).toBe(1)
            sub.emitOutput('DETACHED_BEFORE_SNAPSHOT') // 24 chars -> daemon 49
          },
          async () => {
            receivedChunks.length = 0
            sub.emitOutput(postCapture) // main 35
            await expect.poll(() => runtime.parts.output.getPtyOutputSequence(ptyId)).toBe(35)
            destroyActiveDaemonSockets(server, 'stream')
            await expect.poll(lossCount).toBe(2)
            sub.emitOutput(largeDetached)
          }
        )
      )

      expect(adopted?.result.snapshotSeq).toBe(25)
      expect(
        filterChunksAfterSnapshotBaseline({ seq: adopted?.result.snapshotSeq }, receivedChunks)
      ).toBe(postCapture)

      const recovered = await adoptPane(adapter)
      expect(recovered?.result.snapshotSeq).toBe(35)
      receivedChunks.length = 0
      const afterRecovery = 'AFTER_LARGE_DETACHED' // 20 chars
      sub.emitOutput(afterRecovery)
      await expect.poll(() => runtime.parts.output.getPtyOutputSequence(ptyId)).toBe(55)
      expect(
        filterChunksAfterSnapshotBaseline({ seq: recovered?.result.snapshotSeq }, receivedChunks)
      ).toBe(afterRecovery)
    })
  }
)
