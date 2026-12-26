import { ptyPixelSize, rememberPtyCellSize } from '../resize-native-pty'
import { recordConptySpawnStartedAt } from '../../windows/conpty-spawn-time'
import { getPtyActiveProcessLimit } from '../../windows/windows-pty-process-limit'
import { RustPtyHandle, type RustPtyBridgeTransport } from './rust-pty-handle'
import type { RustPtyRpcChannel } from './rust-pty-rpc-channel'
import { attachPtySpawnRetirement } from './rust-pty-spawn-retirement'
import {
  buildRustPtySpawnPayload,
  type BufferedPtyEvent,
  type RustPtySpawnOptions
} from './rust-pty-wire'
import { isRecord } from '#shared/validation/record'

const DEFAULT_RPC_TIMEOUT_MS = 10_000
const DISPOSE_RETIREMENT_TIMEOUT_MS = 15_000

export async function spawnRustPtyOverRpc(params: {
  ptyId: number
  file: string
  args: string[]
  options: RustPtySpawnOptions
  conptyDllPathPromise: Promise<string | undefined>
  isClosed: () => boolean
  rpc: RustPtyRpcChannel
  transport: RustPtyBridgeTransport
  earlyEvents: Map<number, BufferedPtyEvent[]>
  handles: Map<number, RustPtyHandle>
}): Promise<RustPtyHandle> {
  const { ptyId, file, args, options, rpc, earlyEvents, handles } = params
  options.signal?.throwIfAborted()
  if (params.isClosed()) {
    throw new Error('orca-terminal-host bridge is closed')
  }
  const cols = Math.max(1, Math.trunc(options.cols ?? 80))
  const rows = Math.max(1, Math.trunc(options.rows ?? 24))
  const conptyDllPath = options.conptyDllPath ?? (await params.conptyDllPathPromise)
  options.signal?.throwIfAborted()
  if (params.isClosed()) {
    throw new Error('orca-terminal-host bridge is closed')
  }
  const startedAt = Date.now()
  const spawnPayload = buildRustPtySpawnPayload({
    ptyId,
    file,
    args,
    cols,
    rows,
    options,
    conptyDllPath,
    activeProcessLimit: process.platform === 'win32' ? getPtyActiveProcessLimit() : null
  })
  if (process.platform !== 'win32' && options.cell) {
    spawnPayload.pixels = ptyPixelSize(cols, rows, options.cell)
  }
  earlyEvents.set(ptyId, [])
  const retireCancelled = (): Promise<void> =>
    params.isClosed()
      ? Promise.resolve()
      : rpc.call({ op: 'dispose', ptyId }, DISPOSE_RETIREMENT_TIMEOUT_MS).then(
          () => undefined,
          () => undefined
        )
  let payload: unknown
  try {
    payload = await rpc.call(
      spawnPayload,
      options.spawnTimeoutMs ?? DEFAULT_RPC_TIMEOUT_MS,
      options.signal
    )
  } catch (error) {
    earlyEvents.delete(ptyId)
    throw attachPtySpawnRetirement(error, retireCancelled())
  }
  if (
    params.isClosed() ||
    options.signal?.aborted ||
    !isRecord(payload) ||
    typeof payload.pid !== 'number'
  ) {
    earlyEvents.delete(ptyId)
    const retirement = retireCancelled()
    if (options.signal?.aborted) {
      try {
        options.signal.throwIfAborted()
      } catch (abortErr) {
        throw attachPtySpawnRetirement(abortErr, retirement)
      }
    }
    throw attachPtySpawnRetirement(
      new Error(
        params.isClosed()
          ? 'orca-terminal-host bridge closed during spawn'
          : 'Invalid spawn response from orca-terminal-host'
      ),
      retirement
    )
  }
  const handle = new RustPtyHandle({
    handleId: ptyId,
    pid: payload.pid,
    cols,
    rows,
    shellPath: file,
    ...(typeof payload.ptsName === 'string' ? { ptsName: payload.ptsName } : {}),
    hasJob: payload.hasJob === true,
    usesSystemConpty: payload.usesSystemConpty === true,
    transport: params.transport
  })
  if (process.platform === 'win32') {
    recordConptySpawnStartedAt(handle, startedAt)
  }
  if (payload.appliedPixels === true && options.cell) {
    rememberPtyCellSize(handle, options.cell)
  }
  handles.set(ptyId, handle)
  setImmediate(() => {
    const queued = earlyEvents.get(ptyId)
    earlyEvents.delete(ptyId)
    for (const evt of queued ?? []) {
      handle.deliverBufferedEvent(evt)
    }
  })
  return handle
}
