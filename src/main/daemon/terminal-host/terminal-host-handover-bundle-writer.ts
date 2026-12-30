import type { open } from 'node:fs/promises'
import type { HandoverSessionRecord } from '../sessions/session-handover-state'
import type { TerminalHostHandoverBundle } from './terminal-host-handover-bundle'

type BundleHandle = Awaited<ReturnType<typeof open>>

// The terminal host buffers live output only up to a cap during a takeover, so kept output must not prolong it.
const KEPT_OUTPUT_MAX_BYTES = 64 * 1024 * 1024
const KEPT_OUTPUT_MAX_MS = 1_000

async function writeAllHandoverText(
  handle: BundleHandle,
  text: string,
  position: number
): Promise<number> {
  const buf = Buffer.from(text, 'utf8')
  let offset = 0
  while (offset < buf.length) {
    const { bytesWritten } = await handle.write(buf, offset, buf.length - offset, position + offset)
    if (bytesWritten <= 0) {
      throw new Error('Short write while writing handover bundle')
    }
    offset += bytesWritten
  }
  return position + offset
}

function withoutKeptOutput(record: HandoverSessionRecord): HandoverSessionRecord {
  return { ...record, output: { ...record.output, pendingOutputParts: undefined } }
}

/** Resolves false when a session cannot be exported. */
export async function writeHandoverBundle(
  handle: BundleHandle,
  header: TerminalHostHandoverBundle,
  sessions: readonly { exportHandoverRecord: () => Promise<HandoverSessionRecord | null> }[]
): Promise<boolean> {
  let keptBytes = 0
  const write = async (maxKeptBytes: number): Promise<boolean> => {
    const keepUntil = performance.now() + KEPT_OUTPUT_MAX_MS
    let position = await writeAllHandoverText(handle, `${JSON.stringify(header)}\n`, 0)
    for (const session of sessions) {
      const record = await session.exportHandoverRecord()
      if (!record) {
        return false
      }
      const plain = JSON.stringify(withoutKeptOutput(record))
      let line = plain
      if (record.output.pendingOutputParts && performance.now() < keepUntil) {
        const full = JSON.stringify(record)
        const extra = Buffer.byteLength(full) - Buffer.byteLength(plain)
        if (keptBytes + extra <= maxKeptBytes) {
          keptBytes += extra
          line = full
        }
      }
      position = await writeAllHandoverText(handle, `${line}\n`, position)
    }
    return true
  }
  try {
    return await write(KEPT_OUTPUT_MAX_BYTES)
  } catch (error) {
    if (keptBytes === 0) {
      throw error
    }
    // A full disk must not refuse a takeover that fits without the kept output.
    console.warn('[daemon] Writing the handover bundle again without kept output:', error)
    await handle.truncate(0)
    return await write(0)
  }
}
