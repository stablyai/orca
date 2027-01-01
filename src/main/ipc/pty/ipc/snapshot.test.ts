import { afterEach, describe, expect, it } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import type { HeadlessScreensPart } from '../../../runtime/terminal/output/headless-screens-part'
import type { TerminalOutputPart } from '../../../runtime/terminal/output/terminal-output-part'
import { PtyPendingDataDrainQueue } from '../../../pty/delivery/pty-pending-data-drain-queue'
import {
  noopPtyIpcSurface,
  setPtyHostBindings
} from '../../../runtime/terminal/pty/pty-host-bindings'
import { installPtySnapshotIpcHandlers } from './snapshot'

type SnapshotResult = {
  data?: string
  seq?: number
  pendingDeliveryStartSeq?: number
  colorState?: unknown
} | null

function installHandler(
  output: Pick<TerminalOutputPart, 'getPtyOutputSequence'>,
  screens: Pick<HeadlessScreensPart, 'serializeHiddenOutputRecoveryBuffer'>
) {
  const handlers = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>()
  setPtyHostBindings({
    ipc: {
      ...noopPtyIpcSurface,
      handle: (channel, listener) => {
        handlers.set(channel, listener)
      }
    }
  })
  const pendingData = new PtyPendingDataDrainQueue(() => 'active')
  installPtySnapshotIpcHandlers({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: pty:getMainBufferSnapshot only calls these three part methods.
    runtime: {
      parts: { output, screens: { readHeadlessTerminalColorState: () => undefined, ...screens } }
    } as unknown as OrcaRuntimeService,
    pendingData
  })
  const rawHandler = handlers.get('pty:getMainBufferSnapshot')
  if (!rawHandler) {
    throw new Error('pty:getMainBufferSnapshot handler was not registered')
  }
  const handler = async (
    event: IpcMainInvokeEvent,
    args: { id?: unknown; opts?: { scrollbackRows?: unknown } }
  ): Promise<SnapshotResult> => {
    const value = await rawHandler(event, args)
    if (value === null || typeof value !== 'object') {
      return null
    }
    const seq = 'seq' in value && typeof value.seq === 'number' ? value.seq : undefined
    const pendingDeliveryStartSeq =
      'pendingDeliveryStartSeq' in value && typeof value.pendingDeliveryStartSeq === 'number'
        ? value.pendingDeliveryStartSeq
        : undefined
    const data = 'data' in value && typeof value.data === 'string' ? value.data : undefined
    const colorState = 'colorState' in value ? value.colorState : undefined
    return { data, seq, pendingDeliveryStartSeq, colorState }
  }
  return { handler, pendingData }
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler ignores the event argument.
const FAKE_EVENT = {} as IpcMainInvokeEvent

afterEach(() => {
  setPtyHostBindings({})
})

describe('pty:getMainBufferSnapshot pendingDeliveryStartSeq', () => {
  it('keeps pendingDeliveryStartSeq below snapshot.seq when runtime recovery returns a provider snapshot ahead of main stream', async () => {
    const { handler } = installHandler(
      { getPtyOutputSequence: () => 500 },
      {
        serializeHiddenOutputRecoveryBuffer: async () => ({
          data: 'recovered-output\r\n',
          cols: 80,
          rows: 24,
          seq: 518
        })
      }
    )

    const result = await handler(FAKE_EVENT, { id: 'pty-ahead' })
    expect(result?.seq).toBe(518)
    expect(result?.pendingDeliveryStartSeq).toBe(500)
  })

  it('keeps pendingDeliveryStartSeq at runtimeSeqBeforeSnapshot when live bytes flush during snapshot await', async () => {
    let runtimeSeq = 500
    const { handler } = installHandler(
      { getPtyOutputSequence: () => runtimeSeq },
      {
        serializeHiddenOutputRecoveryBuffer: async () => {
          runtimeSeq = 518
          return {
            data: 'recovered-output\r\n',
            cols: 80,
            rows: 24,
            seq: 518
          }
        }
      }
    )

    const result = await handler(FAKE_EVENT, { id: 'pty-mid-await' })
    expect(result?.seq).toBe(518)
    expect(result?.pendingDeliveryStartSeq).toBe(500)
  })

  it('reads again when a shared capture ends before output the pane already received', async () => {
    const captures = [
      { data: 'rows to 1443', cols: 80, rows: 24, seq: 400 },
      { data: 'rows to 1499', cols: 80, rows: 24, seq: 500 }
    ]
    const { handler } = installHandler(
      { getPtyOutputSequence: () => 500 },
      { serializeHiddenOutputRecoveryBuffer: async () => captures.shift() ?? null }
    )

    const result = await handler(FAKE_EVENT, { id: 'pty-shared-capture' })
    expect(result?.data).toBe('rows to 1499')
  })
})
