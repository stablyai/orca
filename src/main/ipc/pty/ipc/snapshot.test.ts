import { afterEach, describe, expect, it } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import { PtyPendingDataDrainQueue } from '../delivery/pty-pending-data-drain-queue'
import { noopPtyIpcSurface, setPtyHostBindings } from '../pty-host-bindings'
import { installPtySnapshotIpcHandlers } from './snapshot'
import { getLocalPtyProvider, setLocalPtyProvider } from '../../../providers/pty/registry'
import { providerSnapshotRequiredPtys } from '../delivery/visibility-state'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import type { TerminalColorState } from '../../../../shared/terminal/protocol/queries/terminal-view-attributes'

type SnapshotResult = {
  data?: string
  seq?: number
  pendingDeliveryStartSeq?: number
  colorState?: unknown
} | null

function installHandler(
  runtime: Pick<
    OrcaRuntimeService,
    'getPtyOutputSequence' | 'serializeHiddenOutputRecoveryBuffer'
  > &
    Partial<Pick<OrcaRuntimeService, 'readHeadlessTerminalColorState'>>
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
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: pty:getMainBufferSnapshot only calls these three runtime methods.
    runtime: {
      readHeadlessTerminalColorState: () => undefined,
      ...runtime
    } as OrcaRuntimeService,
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
    const { handler } = installHandler({
      getPtyOutputSequence: () => 500,
      serializeHiddenOutputRecoveryBuffer: async () => ({
        data: 'recovered-output\r\n',
        cols: 80,
        rows: 24,
        seq: 518
      })
    })

    const result = await handler(FAKE_EVENT, { id: 'pty-ahead' })
    expect(result?.seq).toBe(518)
    expect(result?.pendingDeliveryStartSeq).toBe(500)
  })

  it('keeps pendingDeliveryStartSeq at runtimeSeqBeforeSnapshot when live bytes flush during snapshot await', async () => {
    let runtimeSeq = 500
    const { handler } = installHandler({
      getPtyOutputSequence: () => runtimeSeq,
      serializeHiddenOutputRecoveryBuffer: async () => {
        runtimeSeq = 518
        return {
          data: 'recovered-output\r\n',
          cols: 80,
          rows: 24,
          seq: 518
        }
      }
    })

    const result = await handler(FAKE_EVENT, { id: 'pty-mid-await' })
    expect(result?.seq).toBe(518)
    expect(result?.pendingDeliveryStartSeq).toBe(500)
  })

  it('matches snapshot.seq when the PTY is idle with no pending or ahead-of-stream bytes', async () => {
    const { handler } = installHandler({
      getPtyOutputSequence: () => 500,
      serializeHiddenOutputRecoveryBuffer: async () => ({
        data: 'idle prompt',
        cols: 80,
        rows: 24,
        seq: 500
      })
    })

    const result = await handler(FAKE_EVENT, { id: 'pty-idle' })
    expect(result?.seq).toBe(500)
    expect(result?.pendingDeliveryStartSeq).toBe(500)
  })
})

describe('pty:getMainBufferSnapshot color state (#58726)', () => {
  const COLOR_STATE: TerminalColorState = {
    ansiReset: false,
    ansi: [],
    special: [
      ['background', [0x40, 0x60, 0x20]],
      ['foreground', null]
    ]
  }

  it('attaches main’s tracked OSC colors to a daemon image, which never carries them', async () => {
    const { handler } = installHandler({
      getPtyOutputSequence: () => 500,
      // Daemon-backed panes restore from the provider's model whenever scrollback is requested.
      serializeHiddenOutputRecoveryBuffer: async () => ({ data: 'daemon', cols: 80, rows: 24 }),
      readHeadlessTerminalColorState: () => COLOR_STATE
    })

    const result = await handler(FAKE_EVENT, { id: 'pty-daemon', opts: { scrollbackRows: 5000 } })
    expect(result).toMatchObject({ data: 'daemon', colorState: COLOR_STATE })
  })

  it('attaches main’s post-gap colors to the provider image a data gap requires', async () => {
    const previousProvider = getLocalPtyProvider()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the gap path only calls getBufferSnapshot.
    setLocalPtyProvider({
      getBufferSnapshot: async () => ({ data: 'gap', cols: 80, rows: 24, seq: 900 })
    } as unknown as IPtyProvider)
    providerSnapshotRequiredPtys.add('pty-gap')
    try {
      const { handler } = installHandler({
        getPtyOutputSequence: () => 900,
        serializeHiddenOutputRecoveryBuffer: async () => null,
        readHeadlessTerminalColorState: () => COLOR_STATE
      })

      const result = await handler(FAKE_EVENT, { id: 'pty-gap' })
      expect(result).toMatchObject({ data: 'gap', seq: 900, colorState: COLOR_STATE })
    } finally {
      providerSnapshotRequiredPtys.delete('pty-gap')
      setLocalPtyProvider(previousProvider)
    }
  })
})
