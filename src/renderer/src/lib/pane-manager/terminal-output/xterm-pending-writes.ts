/** Writes xterm accepted but has not finished parsing, oldest first; xterm has no public reader. */
export function readPendingXtermWrites(terminal: object): unknown[] {
  const core = '_core' in terminal ? terminal._core : null
  if (!core || typeof core !== 'object' || !('_writeBuffer' in core)) {
    return []
  }
  const wb = core._writeBuffer
  if (!wb || typeof wb !== 'object' || !('_writeBuffer' in wb) || !Array.isArray(wb._writeBuffer)) {
    return []
  }
  const offset =
    '_bufferOffset' in wb && typeof wb._bufferOffset === 'number' && wb._bufferOffset > 0
      ? wb._bufferOffset
      : 0
  return wb._writeBuffer.slice(offset)
}
