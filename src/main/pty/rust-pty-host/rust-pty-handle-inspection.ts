import type { JobTerminationOutcome } from '../../windows/windows-pty-job'
import type { RustPtyBridgeTransport } from './rust-pty-handle'
import {
  parseInspectResult,
  parsePositiveIntArray,
  type RustPtyInspectResult
} from './rust-pty-wire'
import { isRecord } from '#shared/validation/record'

export async function terminateRustPtyOwnedTree(params: {
  handleId: number
  pid: number
  hasJob: boolean
  exited: boolean
  disposed: boolean
  transport: RustPtyBridgeTransport
}): Promise<JobTerminationOutcome> {
  if (
    process.platform !== 'win32' ||
    !params.hasJob ||
    params.exited ||
    params.disposed ||
    params.transport.isClosed()
  ) {
    return 'unavailable'
  }
  try {
    const raw = await params.transport.callControl(
      { op: 'terminateJob', ptyId: params.handleId, shellPid: params.pid },
      2_000
    )
    return isRecord(raw) && raw.terminated === true ? 'terminated' : 'unavailable'
  } catch {
    return 'unavailable'
  }
}

export async function listRustPtyOwnedProcessIds(params: {
  handleId: number
  hasJob: boolean
  exited: boolean
  disposed: boolean
  transport: RustPtyBridgeTransport
}): Promise<readonly number[] | null> {
  if (process.platform !== 'win32' || !params.hasJob || params.exited || params.disposed) {
    return null
  }
  try {
    const raw = await params.transport.callControl(
      { op: 'listJobPids', ptyId: params.handleId },
      1_500
    )
    return isRecord(raw) ? parsePositiveIntArray(raw.pids) : null
  } catch {
    return null
  }
}

export async function inspectRustPtyProcess(params: {
  handleId: number
  exited: boolean
  disposed: boolean
  transport: RustPtyBridgeTransport
}): Promise<RustPtyInspectResult | null> {
  if (params.exited || params.disposed) {
    return null
  }
  try {
    return parseInspectResult(
      params.handleId,
      await params.transport.callControl({ op: 'inspect', ptyId: params.handleId }, 2_000)
    )
  } catch {
    return null
  }
}
