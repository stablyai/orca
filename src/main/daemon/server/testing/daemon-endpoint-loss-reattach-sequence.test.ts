import '../../pty-subprocess/testing/mock-descendant-sweep'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { IpcMainInvokeEvent } from 'electron'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DaemonServer } from '../daemon-server'
import { DaemonPtyAdapter } from '../../providers/adapter/daemon-pty-adapter'
import { getDaemonSocketPath } from '../../launch/daemon-spawner'
import type { SubprocessHandle } from '../../sessions/session-subprocess-handle'
import { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import { completePaneAdoption } from '../../../ipc/pty/pane/complete-pane-adoption'
import { createRuntimePtySpawnState } from '../../../ipc/pty/runtime/spawn-state'
import type { PtyRuntimeControllerDeps } from '../../../ipc/pty/runtime/controller-deps'
import { executePtySpawn } from '../../../ipc/pty/spawn/spawn-execute'
import { clearProviderPtyState } from '../../../ipc/pty/provider/state-cleanup'
import { getLocalPtyProvider, setLocalPtyProvider } from '../../../ipc/pty/provider/registry'
import { installPtySnapshotIpcHandlers } from '../../../ipc/pty/ipc/snapshot'
import { PtyPendingDataDrainQueue } from '../../../ipc/pty/delivery/pty-pending-data-drain-queue'
import { noopPtyIpcSurface, setPtyHostBindings } from '../../../ipc/pty/pty-host-bindings'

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

function isAdapterConnected(adapter: DaemonPtyAdapter): boolean {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test reads the adapter's private daemon client to wait for its background reconnect.
  return (adapter as unknown as { client: { isConnected: () => boolean } }).client.isConnected()
}

function readMainBufferSnapshot(value: unknown): {
  data: string
  seq?: number
  pendingDeliveryStartSeq?: number
} {
  if (typeof value !== 'object' || value === null || !('data' in value)) {
    throw new Error('Expected non-null snapshot object with data')
  }
  if (typeof value.data !== 'string') {
    throw new Error('Expected snapshot data string')
  }
  const seq = 'seq' in value && typeof value.seq === 'number' ? value.seq : undefined
  const pendingDeliveryStartSeq =
    'pendingDeliveryStartSeq' in value && typeof value.pendingDeliveryStartSeq === 'number'
      ? value.pendingDeliveryStartSeq
      : undefined
  return {
    data: value.data,
    ...(seq !== undefined ? { seq } : {}),
    ...(pendingDeliveryStartSeq !== undefined ? { pendingDeliveryStartSeq } : {})
  }
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: pty:getMainBufferSnapshot ignores the event argument.
const FAKE_IPC_EVENT = {} as IpcMainInvokeEvent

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
        const seq = runtime.onPtyData(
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
          runtime.notePtyEndpointLoss(payload.id, payload.lostConnection)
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
      runtime.setPtyController({
        write: (id, data) => adapter.write(id, data),
        kill: () => true,
        getForegroundProcess: (id) => adapter.getForegroundProcess(id),
        getSize: () => ({ cols: 80, rows: 24 }),
        hasPty: (id) => adapter.hasPty(id),
        serializeProviderBuffer: (id, opts) => adapter.getBufferSnapshot(id, opts)
      })
    })

    afterEach(async () => {
      setPtyHostBindings({})
      clearProviderPtyState(ptyId, { exitProven: true })
      await runtime.onPtyExit(ptyId, 0)
      adapter.dispose()
      await server.shutdown()
      rmSync(dir, { recursive: true, force: true })
    })

    it('re-anchors provider offset on completePaneAdoption after consecutive socket drops so post-snapshot output is never dropped', async () => {
      const receivedChunks: PublishedChunk[] = []
      let writeUnavailableCount = 0
      bindAdapterOutput(receivedChunks, () => {
        writeUnavailableCount++
      })

      const initial = await adapter.spawn({ sessionId: ptyId, cols: 80, rows: 24 })
      runtime.synchronizePtyOutputSequenceFromProvider(ptyId, initial.providerSequence!, 0)

      sub.emitOutput('hello-initial\r\n') // 15 chars
      await expect.poll(() => runtime.getPtyOutputSequence(ptyId)).toBe(15)

      destroyActiveDaemonSockets(server, 'stream')
      await expect.poll(() => writeUnavailableCount).toBe(1)

      const detachedText = 'DETACHED_OUTPUT_WHILE_OFF' // 25 chars -> daemon seq 40, main seq 15
      sub.emitOutput(detachedText)
      expect(runtime.getPtyOutputSequence(ptyId)).toBe(15)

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
      expect(runtime.getPtyOutputSequence(ptyId)).toBe(15)
      expect(adopted!.result.snapshotSeq).toBe(15)

      receivedChunks.length = 0
      const newChunk1 = 'NEW_PROMPT_12345' // 16 chars
      const newChunk2 = 'AFTER_CROSSING_BOUNDARY' // 23 chars
      sub.emitOutput(newChunk1)
      await expect.poll(() => runtime.getPtyOutputSequence(ptyId)).toBe(31)
      sub.emitOutput(newChunk2)
      await expect.poll(() => runtime.getPtyOutputSequence(ptyId)).toBe(54)

      expect(
        filterChunksAfterSnapshotBaseline({ seq: adopted!.result.snapshotSeq }, receivedChunks)
      ).toBe(newChunk1 + newChunk2)

      // A second socket drop in a row re-arms the flag and re-anchors again without dropping new output.
      destroyActiveDaemonSockets(server, 'control')
      await expect.poll(() => writeUnavailableCount).toBe(2)

      const secondDetachedText = 'SECOND_LOSS_DETACHED' // 20 chars -> daemon seq 99, main seq 54
      sub.emitOutput(secondDetachedText)
      expect(runtime.getPtyOutputSequence(ptyId)).toBe(54)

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
      await expect.poll(() => runtime.getPtyOutputSequence(ptyId)).toBe(75)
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

    it('re-anchors provider offset on executePtySpawn after a control socket drop so post-snapshot output is never dropped', async () => {
      const receivedChunks: PublishedChunk[] = []
      let writeUnavailableCount = 0
      bindAdapterOutput(receivedChunks, () => {
        writeUnavailableCount++
      })

      const initial = await adapter.spawn({ sessionId: ptyId, cols: 80, rows: 24 })
      runtime.synchronizePtyOutputSequenceFromProvider(ptyId, initial.providerSequence!, 0)
      sub.emitOutput('hello-initial\r\n') // 15 chars
      await expect.poll(() => runtime.getPtyOutputSequence(ptyId)).toBe(15)

      destroyActiveDaemonSockets(server, 'control')
      await expect.poll(() => writeUnavailableCount).toBe(1)

      sub.emitOutput('DETACHED_CONTROL_DROP_25!') // 25 chars -> daemon seq 40, main seq 15
      expect(runtime.getPtyOutputSequence(ptyId)).toBe(15)

      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: executePtySpawn only reads runtime and trustedTerminalHandleEnv on this path.
      const deps = {
        runtime,
        trustedTerminalHandleEnv: new Set<string>()
      } as unknown as PtyRuntimeControllerDeps
      const ctx = createRuntimePtySpawnState(deps, {
        cols: 80,
        rows: 24,
        worktreeId,
        sessionId: ptyId
      })
      ctx.provider = adapter
      ctx.spawnOptions = { cols: 80, rows: 24, sessionId: ptyId }

      const previous = getLocalPtyProvider()
      setLocalPtyProvider(adapter)
      try {
        await executePtySpawn(ctx, { sessionId: ptyId, paneKey: null }, async () => {})
      } finally {
        setLocalPtyProvider(previous)
      }
      expect(runtime.getPtyOutputSequence(ptyId)).toBe(15)
      expect(ctx.provedSnapshotSeq).toBe(15)

      receivedChunks.length = 0
      const postOutput = 'TYPED_CMD_OUTPUT_25_CHARS' // 25 chars
      sub.emitOutput(postOutput)
      await expect.poll(() => runtime.getPtyOutputSequence(ptyId)).toBe(40)

      expect(
        filterChunksAfterSnapshotBaseline({ seq: ctx.provedSnapshotSeq }, receivedChunks)
      ).toBe(postOutput)
    })

    it('re-anchors provider offset for hidden-tab restore (snapshot.ts + provider-terminal-buffers.ts) after a socket drop', async () => {
      const receivedChunks: PublishedChunk[] = []
      let writeUnavailableCount = 0
      bindAdapterOutput(receivedChunks, () => {
        writeUnavailableCount++
      })

      const initial = await adapter.spawn({ sessionId: ptyId, cols: 80, rows: 24 })
      runtime.synchronizePtyOutputSequenceFromProvider(ptyId, initial.providerSequence!, 0)
      sub.emitOutput('hello-initial\r\n') // 15 chars
      await expect.poll(() => runtime.getPtyOutputSequence(ptyId)).toBe(15)

      destroyActiveDaemonSockets(server, 'stream')
      await expect.poll(() => writeUnavailableCount).toBe(1)

      const detachedText = 'DETACHED_OUTPUT_WHILE_OFF' // 25 chars -> daemon seq 40, main seq 15
      sub.emitOutput(detachedText)

      // Background main attach (same path as MainDaemonAttachments -> attachPtyFromRuntimeController).
      const seqBefore = runtime.getPtyOutputSequence(ptyId)
      const attachResult = await adapter.attach(ptyId)
      expect(attachResult.providerSequence).toMatchObject({ value: 40, generation: 'continued' })
      runtime.synchronizePtyOutputSequenceFromProvider(
        ptyId,
        attachResult.providerSequence!,
        seqBefore
      )
      expect(runtime.getPtyOutputSequence(ptyId)).toBe(15)

      const handlers = new Map<string, (e: IpcMainInvokeEvent, ...a: unknown[]) => unknown>()
      setPtyHostBindings({
        ipc: {
          ...noopPtyIpcSurface,
          handle: (channel, listener) => {
            handlers.set(channel, listener)
          }
        }
      })
      const pendingData = new PtyPendingDataDrainQueue(() => 'active')
      installPtySnapshotIpcHandlers({ runtime, pendingData })
      const getSnapshot = handlers.get('pty:getMainBufferSnapshot')!

      const snapshot = readMainBufferSnapshot(await getSnapshot(FAKE_IPC_EVENT, { id: ptyId }))
      expect(snapshot.data).toContain(detachedText)
      expect(snapshot.seq).toBe(15)
      expect(snapshot.pendingDeliveryStartSeq).toBe(15)

      receivedChunks.length = 0
      const postOutput = 'NEW_AFTER_HIDDEN_RESTORE!' // 25 chars
      sub.emitOutput(postOutput)
      await expect.poll(() => runtime.getPtyOutputSequence(ptyId)).toBe(40)

      expect(filterChunksAfterSnapshotBaseline(snapshot, receivedChunks)).toBe(postOutput)
    })

    it('keeps normal warm reattach snapshotSeq unchanged when counters are aligned', async () => {
      const receivedChunks: PublishedChunk[] = []
      bindAdapterOutput(receivedChunks)

      const initial = await adapter.spawn({ sessionId: ptyId, cols: 80, rows: 24 })
      runtime.synchronizePtyOutputSequenceFromProvider(ptyId, initial.providerSequence!, 0)

      sub.emitOutput('warm-output-line\r\n') // 18 chars
      await expect.poll(() => runtime.getPtyOutputSequence(ptyId)).toBe(18)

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
      expect(adopted!.result.snapshotSeq).toBe(18)

      // Pre-snapshot backlog duplicate is deduped, while post-snapshot output passes through.
      expect(
        filterChunksAfterSnapshotBaseline({ seq: adopted!.result.snapshotSeq }, [
          { data: 'warm-output-line\r\n', seq: 18, rawLength: 18 }
        ])
      ).toBe('')

      receivedChunks.length = 0
      const liveAfter = 'fresh-after-warm\r\n'
      sub.emitOutput(liveAfter)
      await expect.poll(() => runtime.getPtyOutputSequence(ptyId)).toBe(36)

      expect(
        filterChunksAfterSnapshotBaseline({ seq: adopted!.result.snapshotSeq }, receivedChunks)
      ).toBe(liveAfter)
    })

    it('includes pre-loss live output when endpoint loss occurs after beforeAttach is captured', async () => {
      const receivedChunks: PublishedChunk[] = []
      let writeUnavailableCount = 0
      bindAdapterOutput(receivedChunks, () => {
        writeUnavailableCount++
      })

      const initial = await adapter.spawn({ sessionId: ptyId, cols: 80, rows: 24 })
      runtime.synchronizePtyOutputSequenceFromProvider(ptyId, initial.providerSequence!, 0)
      sub.emitOutput('hello-initial\r\n') // 15 chars
      await expect.poll(() => runtime.getPtyOutputSequence(ptyId)).toBe(15)

      // Mid-attach drop with D = 0 detached bytes: beforeAttach=15, 10 live bytes reach main (25), then socket drops.
      let midAttachDetached = ''
      let expectedDrops = 0
      const midAttachSpawnProvider = {
        spawn: async (opts: Parameters<typeof adapter.spawn>[0]) => {
          const targetBeforeDrop = runtime.getPtyOutputSequence(ptyId) + 10
          sub.emitOutput('0123456789')
          await expect.poll(() => runtime.getPtyOutputSequence(ptyId)).toBe(targetBeforeDrop)
          expectedDrops++
          destroyActiveDaemonSockets(server, 'stream')
          await expect.poll(() => writeUnavailableCount).toBe(expectedDrops)
          if (midAttachDetached.length > 0) {
            sub.emitOutput(midAttachDetached)
          }
          return await adapter.spawn(opts)
        }
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: completePaneAdoption only invokes provider.spawn during attach.
      const midAttachProvider = midAttachSpawnProvider as unknown as IPtyProvider

      const zeroDetached = await completePaneAdoption({
        runtime,
        store: undefined,
        provider: midAttachProvider,
        connectionId: null,
        spawnOptions: { cols: 80, rows: 24 },
        owner: { tabId, leafId, ptyId },
        worktreeId
      })

      expect(runtime.getPtyOutputSequence(ptyId)).toBe(25)
      // Must anchor at lossSeq (25), not the stale beforeAttach (15), so future snapshots stay >= mainSeq.
      expect(zeroDetached?.result.snapshotSeq).toBe(25)
      const zeroDetachedBuffer = await runtime.serializeAuthoritativeTerminalBuffer(ptyId)
      expect(zeroDetachedBuffer?.seq).toBe(25)

      // Mid-attach drop with D = 20 detached bytes: beforeAttach=25, 10 live bytes reach main (35), then 20 detached bytes.
      midAttachDetached = 'MID_ATTACH_DETACHED!' // 20 chars -> daemon seq 55, main seq 35
      const withDetached = await completePaneAdoption({
        runtime,
        store: undefined,
        provider: midAttachProvider,
        connectionId: null,
        spawnOptions: { cols: 80, rows: 24 },
        owner: { tabId, leafId, ptyId },
        worktreeId
      })

      expect(runtime.getPtyOutputSequence(ptyId)).toBe(35)
      expect(withDetached?.result.snapshot).toContain(midAttachDetached)
      expect(withDetached?.result.snapshotSeq).toBe(35)
      const withDetachedBuffer = await runtime.serializeAuthoritativeTerminalBuffer(ptyId)
      expect(withDetachedBuffer?.seq).toBe(35)

      receivedChunks.length = 0
      const postOutput = 'AFTER_MID_ATTACH_LOSS' // 21 chars
      sub.emitOutput(postOutput)
      await expect.poll(() => runtime.getPtyOutputSequence(ptyId)).toBe(56)
      expect(
        filterChunksAfterSnapshotBaseline({ seq: withDetached?.result.snapshotSeq }, receivedChunks)
      ).toBe(postOutput)
    })

    /** Spawns the session with 15 chars main has seen; returns the endpoint-loss count. */
    async function spawnWithInitialOutput(receivedChunks: PublishedChunk[]): Promise<() => number> {
      let writeUnavailableCount = 0
      bindAdapterOutput(receivedChunks, () => {
        writeUnavailableCount++
      })
      const initial = await adapter.spawn({ sessionId: ptyId, cols: 80, rows: 24 })
      runtime.synchronizePtyOutputSequenceFromProvider(ptyId, initial.providerSequence!, 0)
      sub.emitOutput('hello-initial\r\n') // 15 chars
      await expect.poll(() => runtime.getPtyOutputSequence(ptyId)).toBe(15)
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
            await expect.poll(() => runtime.getPtyOutputSequence(ptyId)).toBe(25)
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
      await expect.poll(() => runtime.getPtyOutputSequence(ptyId)).toBe(46)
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
            await expect.poll(() => runtime.getPtyOutputSequence(ptyId)).toBe(25)
            destroyActiveDaemonSockets(server, 'stream')
            await expect.poll(lossCount).toBe(1)
            sub.emitOutput('DETACHED_BEFORE_SNAPSHOT') // 24 chars -> daemon 49
          },
          async () => {
            receivedChunks.length = 0
            sub.emitOutput(postCapture) // main 35
            await expect.poll(() => runtime.getPtyOutputSequence(ptyId)).toBe(35)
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
      await expect.poll(() => runtime.getPtyOutputSequence(ptyId)).toBe(55)
      expect(
        filterChunksAfterSnapshotBaseline({ seq: recovered?.result.snapshotSeq }, receivedChunks)
      ).toBe(afterRecovery)
    })

    it('consumes a second drop that lands before the snapshot so the live stream keeps its offset', async () => {
      const receivedChunks: PublishedChunk[] = []
      const lossCount = await spawnWithInitialOutput(receivedChunks)

      destroyActiveDaemonSockets(server, 'stream')
      await expect.poll(lossCount).toBe(1)
      sub.emitOutput('DETACHED_BEFORE_ATTACH_20') // 25 chars -> daemon 40, main 15

      const adopted = await adoptPane(
        providerWithAttachWindow(
          async () => {
            // The reconnected connection drops again before the attach is answered.
            await expect.poll(() => isAdapterConnected(adapter)).toBe(true)
            destroyActiveDaemonSockets(server, 'stream')
            await expect.poll(lossCount).toBe(2)
          },
          async () => {}
        )
      )
      expect(adopted?.result.snapshotSeq).toBe(15)

      sub.emitOutput('LIVE_AFTER') // 10 chars -> main 25
      await expect.poll(() => runtime.getPtyOutputSequence(ptyId)).toBe(25)

      // Output produced between the next attach's start and its snapshot is inside that snapshot.
      const insideSnapshot = 'IN_SNAPSHOT' // 11 chars -> main 36
      const warm = await adoptPane(
        providerWithAttachWindow(
          async () => {
            sub.emitOutput(insideSnapshot)
            await expect.poll(() => runtime.getPtyOutputSequence(ptyId)).toBe(36)
          },
          async () => {}
        )
      )
      expect(warm?.result.snapshot).toContain(insideSnapshot)
      expect(warm?.result.snapshotSeq).toBe(36)
      expect((await runtime.serializeAuthoritativeTerminalBuffer(ptyId))?.seq).toBe(36)
    })

    it('keeps a single drop after the snapshot pending so the re-attach it forces re-anchors', async () => {
      const receivedChunks: PublishedChunk[] = []
      const lossCount = await spawnWithInitialOutput(receivedChunks)

      const postCapture = 'POST_SNAP!' // 10 chars -> main 25
      const detached = 'DETACHED_AFTER_SNAPSHOT' // 23 chars -> daemon 48, main 25
      const adopted = await adoptPane(
        providerWithAttachWindow(
          async () => {},
          async () => {
            receivedChunks.length = 0
            sub.emitOutput(postCapture)
            await expect.poll(() => runtime.getPtyOutputSequence(ptyId)).toBe(25)
            destroyActiveDaemonSockets(server, 'stream')
            await expect.poll(lossCount).toBe(1)
            sub.emitOutput(detached)
          }
        )
      )
      expect(adopted?.result.snapshotSeq).toBe(15)
      expect(
        filterChunksAfterSnapshotBaseline({ seq: adopted?.result.snapshotSeq }, receivedChunks)
      ).toBe(postCapture)

      const recovered = await adoptPane(adapter)
      expect(recovered?.result.snapshot).toContain(detached)
      expect(recovered?.result.snapshotSeq).toBe(25)
      receivedChunks.length = 0
      const afterRecovery = 'AFTER_RECOVERY' // 14 chars
      sub.emitOutput(afterRecovery)
      await expect.poll(() => runtime.getPtyOutputSequence(ptyId)).toBe(39)
      expect(
        filterChunksAfterSnapshotBaseline({ seq: recovered?.result.snapshotSeq }, receivedChunks)
      ).toBe(afterRecovery)
    })

    it('keeps a drop of the connection that answered a reset reply pending for the next attach', async () => {
      const receivedChunks: PublishedChunk[] = []
      const lossCount = await spawnWithInitialOutput(receivedChunks)

      // The process exits and a respawn starts a new provider generation under the same id.
      sub.handle.forceKill()
      await expect.poll(() => adapter.hasPty(ptyId)).toBe(false)
      sub = createControllableSubprocess()
      const respawned = await adapter.spawn({ sessionId: ptyId, cols: 80, rows: 24 })
      expect(respawned.providerSequence).toMatchObject({ value: 0, generation: 'reset' })
      // Before main reconciles the reply, its connection carries output and then drops.
      sub.emitOutput('NEW_OUTPUT') // 10 chars -> main 25, daemon 10
      await expect.poll(() => runtime.getPtyOutputSequence(ptyId)).toBe(25)
      destroyActiveDaemonSockets(server, 'stream')
      await expect.poll(lossCount).toBe(1)
      const detached = 'DETACHED_AFTER_RESET_REPLY_25' // 29 chars -> daemon 39
      sub.emitOutput(detached)
      runtime.synchronizePtyOutputSequenceFromProvider(ptyId, respawned.providerSequence!, 15)
      expect(runtime.getPtyOutputSequence(ptyId)).toBe(25)

      const recovered = await adoptPane(adapter)
      expect(recovered?.result.snapshot).toContain(detached)
      expect(recovered?.result.snapshotSeq).toBe(25)
      receivedChunks.length = 0
      const afterRecovery = 'AFTER_RECOVERY' // 14 chars
      sub.emitOutput(afterRecovery)
      await expect.poll(() => runtime.getPtyOutputSequence(ptyId)).toBe(39)
      expect(
        filterChunksAfterSnapshotBaseline({ seq: recovered?.result.snapshotSeq }, receivedChunks)
      ).toBe(afterRecovery)
    })

    it('does not cap a hidden-tab snapshot on a refusal that dropped no connection', async () => {
      const receivedChunks: PublishedChunk[] = []
      const lossCount = await spawnWithInitialOutput(receivedChunks)

      // A drop and main re-attach make hidden-tab restore read the provider snapshot.
      destroyActiveDaemonSockets(server, 'stream')
      await expect.poll(lossCount).toBe(1)
      sub.emitOutput('DETACHED_OUTPUT_WHILE_OFF') // 25 chars -> daemon 40, main 15
      const seqBefore = runtime.getPtyOutputSequence(ptyId)
      const attachResult = await adapter.attach(ptyId)
      runtime.synchronizePtyOutputSequenceFromProvider(
        ptyId,
        attachResult.providerSequence!,
        seqBefore
      )

      // A live connection refusing input reports a loss without naming a dropped connection.
      runtime.notePtyEndpointLoss(ptyId, undefined)
      heldOutput = []
      const inFlight = 'IN_FLIGHT!' // 10 chars, in the daemon snapshot but not yet at main
      sub.emitOutput(inFlight)
      await expect.poll(() => heldOutput?.map((chunk) => chunk.data).join('')).toBe(inFlight)

      const handlers = new Map<string, (e: IpcMainInvokeEvent, ...a: unknown[]) => unknown>()
      setPtyHostBindings({
        ipc: {
          ...noopPtyIpcSurface,
          handle: (channel, listener) => {
            handlers.set(channel, listener)
          }
        }
      })
      installPtySnapshotIpcHandlers({
        runtime,
        pendingData: new PtyPendingDataDrainQueue(() => 'active')
      })
      const getSnapshot = handlers.get('pty:getMainBufferSnapshot')!
      const snapshot = readMainBufferSnapshot(await getSnapshot(FAKE_IPC_EVENT, { id: ptyId }))
      expect(snapshot.data).toContain(inFlight)
      expect(snapshot.seq).toBe(25)

      receivedChunks.length = 0
      const held = heldOutput
      heldOutput = null
      for (const chunk of held ?? []) {
        chunk.release()
      }
      expect(runtime.getPtyOutputSequence(ptyId)).toBe(25)
      expect(filterChunksAfterSnapshotBaseline(snapshot, receivedChunks)).toBe('')
    })

    it('records a drop before a new PTY first reconciles its spawn reply', async () => {
      const receivedChunks: PublishedChunk[] = []
      let writeUnavailableCount = 0
      bindAdapterOutput(receivedChunks, () => {
        writeUnavailableCount++
      })
      const initial = await adapter.spawn({ sessionId: ptyId, cols: 80, rows: 24 })
      // The answering connection carries output and drops before main reconciles the reply.
      sub.emitOutput('hello-initial\r\n') // 15 chars
      await expect.poll(() => runtime.getPtyOutputSequence(ptyId)).toBe(15)
      destroyActiveDaemonSockets(server, 'stream')
      await expect.poll(() => writeUnavailableCount).toBe(1)
      const detached = 'DETACHED_BEFORE_FIRST_SYNC' // 26 chars -> daemon 41
      sub.emitOutput(detached)
      runtime.synchronizePtyOutputSequenceFromProvider(ptyId, initial.providerSequence!, 0)

      const recovered = await adoptPane(adapter)
      expect(recovered?.result.snapshot).toContain(detached)
      expect(recovered?.result.snapshotSeq).toBe(15)
      receivedChunks.length = 0
      const afterRecovery = 'AFTER_RECOVERY' // 14 chars
      sub.emitOutput(afterRecovery)
      await expect.poll(() => runtime.getPtyOutputSequence(ptyId)).toBe(29)
      expect(
        filterChunksAfterSnapshotBaseline({ seq: recovered?.result.snapshotSeq }, receivedChunks)
      ).toBe(afterRecovery)
    })

    it('records a drop before the first continued attach of a running PTY reconciles', async () => {
      const receivedChunks: PublishedChunk[] = []
      let writeUnavailableCount = 0
      bindAdapterOutput(receivedChunks, () => {
        writeUnavailableCount++
      })
      // A running daemon session this runtime has not reconciled yet, as after a restart.
      await adapter.spawn({ sessionId: ptyId, cols: 80, rows: 24 })
      sub.emitOutput('hello-initial\r\n') // 15 chars
      await expect.poll(() => runtime.getPtyOutputSequence(ptyId)).toBe(15)

      const detached = 'DETACHED_AFTER_FIRST_ATTACH' // 27 chars
      const adopted = await adoptPane(
        providerWithAttachWindow(
          async () => {},
          async () => {
            sub.emitOutput('POST_SNAP!') // 10 chars -> main 25
            await expect.poll(() => runtime.getPtyOutputSequence(ptyId)).toBe(25)
            destroyActiveDaemonSockets(server, 'stream')
            await expect.poll(() => writeUnavailableCount).toBe(1)
            sub.emitOutput(detached)
          }
        )
      )
      expect(adopted).not.toBeNull()
      expect(runtime.getPtyOutputSequence(ptyId)).toBe(25)

      const recovered = await adoptPane(adapter)
      expect(recovered?.result.snapshot).toContain(detached)
      expect(recovered?.result.snapshotSeq).toBe(25)
      receivedChunks.length = 0
      const afterRecovery = 'AFTER_RECOVERY' // 14 chars
      sub.emitOutput(afterRecovery)
      await expect.poll(() => runtime.getPtyOutputSequence(ptyId)).toBe(39)
      expect(
        filterChunksAfterSnapshotBaseline({ seq: recovered?.result.snapshotSeq }, receivedChunks)
      ).toBe(afterRecovery)
    })
  }
)
