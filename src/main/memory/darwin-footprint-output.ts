const UNIT_BYTES: Record<string, number> = {
  B: 1,
  K: 1024,
  M: 1024 ** 2,
  G: 1024 ** 3,
  T: 1024 ** 4
}

type ParseResult =
  | { ok: true; footprints: ReadonlyMap<number, number> }
  | {
      ok: false
      reason: 'empty' | 'no-header' | 'malformed-row' | 'duplicate-pid' | 'self-missing'
    }

function parseFootprintRows(
  lines: string[],
  start: number,
  pattern: RegExp,
  top: boolean
): ParseResult {
  const footprints = new Map<number, number>()
  let unmeasured: Set<number> | undefined
  let end = lines.length
  while (end > start && lines[end - 1].trim() === '') {
    end--
  }
  if (end === start) {
    return { ok: false, reason: 'empty' }
  }
  for (let i = start; i < end; i++) {
    const row = pattern.exec(lines[i])
    if (!row) {
      return { ok: false, reason: 'malformed-row' }
    }
    const pid = Number(row[1])
    if (!Number.isSafeInteger(pid)) {
      return { ok: false, reason: 'malformed-row' }
    }
    if (footprints.has(pid) || unmeasured?.has(pid)) {
      return { ok: false, reason: 'duplicate-pid' }
    }
    if (row[2] === undefined) {
      unmeasured ??= new Set()
      unmeasured.add(pid)
      continue
    }
    const bytes = Math.round(Number(row[2]) * (top ? UNIT_BYTES[row[3]] : 1))
    if (!Number.isSafeInteger(bytes)) {
      return { ok: false, reason: 'malformed-row' }
    }
    footprints.set(pid, bytes)
  }
  return footprints.has(process.pid)
    ? { ok: true, footprints }
    : { ok: false, reason: 'self-missing' }
}

export function parseHelperFootprints(stdout: string): ParseResult {
  return parseFootprintRows(stdout.split('\n'), 0, /^(\d+) (\d+)$/, false)
}

export function parseTopFootprints(stdout: string): ParseResult {
  const lines = stdout.split('\n')
  const preamble = lines.slice(0, 40)
  const first = preamble.findIndex((line) => line.trim() !== '')
  const header = preamble.findIndex((line) => /^PID\s+MEM$/.test(line.trim()))
  if (first === -1 || !preamble[first].trimStart().startsWith('Processes:') || header <= first) {
    return { ok: false, reason: 'no-header' }
  }
  return parseFootprintRows(
    lines,
    header + 1,
    /^\s*(\d+)\s+(?:(\d+(?:\.\d+)?)([BKMGT])[+-]?|N\/A|-)\s*$/,
    true
  )
}
