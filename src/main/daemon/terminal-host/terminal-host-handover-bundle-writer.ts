import { chmod, open, rm } from 'node:fs/promises'
import type { HandoverSessionRecord } from '../sessions/session-handover-state'
import { newHandoverBundlePath } from './leftover-handover-bundles'
import type { TerminalHostHandoverBundle } from './terminal-host-handover-bundle'

type BundleHandle = Awaited<ReturnType<typeof open>>

// The terminal host buffers live output only up to a cap during a takeover, so kept output must not prolong it.
const KEPT_OUTPUT_MAX_BYTES = 64 * 1024 * 1024
const KEPT_OUTPUT_MAX_MS = 1_000
/** Their bytes are already limited for the whole daemon. */
const KEPT_IMAGES_MAX_MS = 500
// Together below the 15 s the app waits, so storage that hangs ends with the terminals back in use here.
const FIRST_TRY_MAX_MS = 3_000
const ALL_TRIES_MAX_MS = 11_000

async function writeAllHandoverText(handle: BundleHandle, text: string): Promise<void> {
  const buf = Buffer.from(text, 'utf8')
  let offset = 0
  while (offset < buf.length) {
    const { bytesWritten } = await handle.write(buf, offset, buf.length - offset)
    if (bytesWritten <= 0) {
      throw new Error('Short write while writing handover bundle')
    }
    offset += bytesWritten
  }
}

type KeptOutput = Pick<HandoverSessionRecord['output'], 'pendingOutputParts' | 'images'>

function withKeptOutput(record: HandoverSessionRecord, kept: KeptOutput): HandoverSessionRecord {
  return {
    ...record,
    output: { ...record.output, pendingOutputParts: undefined, images: undefined, ...kept }
  }
}

/** Resolves null when a session cannot be exported. */
export async function writeHandoverBundle(
  dir: string,
  header: TerminalHostHandoverBundle,
  sessions: readonly { exportHandoverRecord: () => Promise<HandoverSessionRecord | null> }[]
): Promise<string | null> {
  let keepImages = true
  let wroteImages = false
  const write = async (path: string, maxKeptBytes: number, isLate: () => boolean) => {
    let keepUntil = performance.now() + KEPT_OUTPUT_MAX_MS
    let imageMs = 0
    let keptBytes = 0
    const handle = await open(path, 'w', 0o600)
    try {
      await writeAllHandoverText(handle, `${JSON.stringify(header)}\n`)
      for (const session of sessions) {
        const record = isLate() ? null : await session.exportHandoverRecord()
        if (!record) {
          return false
        }
        const { pendingOutputParts, images } = record.output
        const plain = JSON.stringify(withKeptOutput(record, {}))
        let line = plain
        if (pendingOutputParts && performance.now() < keepUntil) {
          const full = JSON.stringify(withKeptOutput(record, { pendingOutputParts }))
          const extra = Buffer.byteLength(full) - Buffer.byteLength(plain)
          if (keptBytes + extra <= maxKeptBytes) {
            keptBytes += extra
            line = full
          }
        }
        if (images && keepImages && maxKeptBytes > 0 && imageMs < KEPT_IMAGES_MAX_MS) {
          wroteImages = true
          const startedAt = performance.now()
          const kept = line === plain ? { images } : { pendingOutputParts, images }
          line = JSON.stringify(withKeptOutput(record, kept))
          await writeAllHandoverText(handle, `${line}\n`)
          const spentMs = performance.now() - startedAt
          imageMs += spentMs
          // Images never use up the time the text of later sessions has.
          keepUntil += spentMs
          continue
        }
        await writeAllHandoverText(handle, `${line}\n`)
      }
    } finally {
      await handle.close().catch(() => {})
    }
    if (process.platform !== 'win32') {
      await chmod(path, 0o600).catch(() => {})
    }
    return true
  }
  const attempt = async (maxKeptBytes: number, maxMs: number): Promise<string | null> => {
    const path = newHandoverBundlePath(dir)
    let late = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const limit = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        late = true
        reject(new Error(`Writing the handover bundle took over ${maxMs} ms`))
      }, maxMs)
    })
    // Closing or deleting a file on storage that hangs can hang too, so the limit covers both.
    const writeOrRemove = async (): Promise<string | null> => {
      let written = false
      try {
        written = await write(path, maxKeptBytes, () => late)
      } finally {
        if (!written || late) {
          await rm(path, { force: true }).catch(() => {})
        }
      }
      return written ? path : null
    }
    try {
      return await Promise.race([writeOrRemove(), limit])
    } finally {
      clearTimeout(timer)
    }
  }
  try {
    return await attempt(KEPT_OUTPUT_MAX_BYTES, FIRST_TRY_MAX_MS)
  } catch (error) {
    // Slow storage or a full disk must not refuse a takeover that works without the kept output.
    console.warn('[daemon] Writing the handover bundle again with less kept output:', error)
  }
  let spentMs = FIRST_TRY_MAX_MS
  if (wroteImages) {
    keepImages = false
    try {
      return await attempt(KEPT_OUTPUT_MAX_BYTES, FIRST_TRY_MAX_MS)
    } catch (error) {
      spentMs += FIRST_TRY_MAX_MS
      console.warn('[daemon] Writing the handover bundle again without kept output:', error)
    }
  }
  return await attempt(0, ALL_TRIES_MAX_MS - spentMs)
}
