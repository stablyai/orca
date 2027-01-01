export function normalizeSourceLine(line) {
  return line.replace(/\s+/g, ' ').trim()
}

/** `} catch {}` alone is in almost any file, so an empty block counts as moved only right below the same line. */
export function isMovedEmptyBlock(blockWithLineAbove, baseBlocks) {
  const text = (lines) => `\n${lines.map(normalizeSourceLine).filter(Boolean).join('\n')}\n`
  return baseBlocks.some((block) => text(block).includes(text(blockWithLineAbove)))
}
