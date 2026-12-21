import type { Terminal } from '@xterm/headless'

export type TerminalWithSynchronousWrite = Terminal & { _core?: SynchronousTerminalCore }

type SynchronousTerminalCore = {
  writeSync(data: string): void
  _writeBuffer?: { _isSyncWriting?: boolean }
  _inputHandler?: {
    _parseStack?: { paused?: boolean }
    _parseBuffer?: Uint32Array
  }
}

// Keep one large UTF-32 decode buffer per process instead of one high-water mark per PTY.
let spare: Uint32Array | undefined

export function writeHeadlessSync(core: SynchronousTerminalCore, data: string): void {
  if (data.length < 4096) {
    core.writeSync(data)
    return
  }
  const handler = core._inputHandler
  const original = handler?._parseBuffer
  if (
    !handler ||
    !(original instanceof Uint32Array) ||
    data.length < original.length ||
    handler._parseStack?.paused !== false ||
    core._writeBuffer?._isSyncWriting !== false
  ) {
    core.writeSync(data)
    return
  }

  // InputHandler decodes at most 128 Ki units at once, plus a carried high surrogate.
  const capacity = Math.min(data.length, 131_072) + 1
  const loan = spare && spare.length >= capacity ? spare : new Uint32Array(capacity)
  spare = undefined
  const view = loan.length === capacity ? loan : loan.subarray(0, capacity)
  handler._parseBuffer = view
  core.writeSync(data)

  // A paused parser still owns its input. A nested write may have replaced the buffer.
  if (handler._parseStack?.paused === false && handler._parseBuffer === view) {
    handler._parseBuffer = original
    view.fill(0)
    spare = loan
  }
}
