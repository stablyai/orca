import {
  hasMaskedLineTerminator,
  isValidWeekdayDate,
  lineTerminatorMask,
  readSignedCol,
  readUnsignedCol,
  ScanCursor,
  scanNonWhitespace,
  skipWhitespace,
  trimEndWhitespace
} from '#shared/process-observation/tables/process-table-scan'

export type ProcessTableRow = {
  pid: number
  ppid: number
  pgid: number
  /** Foreground process group of the row's terminal; 0 or -1 without one. */
  tpgid?: number
  zombie?: true
  /** Verbatim lstart; delayed SIGKILL also requires matching pgid and an unambiguous capture boundary. */
  startedAt: string
}

function isNonDigitStart(s: string, index: number, end: number): boolean {
  if (index >= end) {
    return false
  }
  const c = s.charCodeAt(index)
  return c < 0x30 || c > 0x39
}

export function parseProcessTable(
  psOutput: string,
  options: { stat?: true } = {}
): ProcessTableRow[] {
  const withStat = options.stat === true
  const rows: ProcessTableRow[] = []
  const len = psOutput.length
  const termMask = lineTerminatorMask(psOutput)
  const cur = new ScanCursor()
  let pos = 0

  while (pos <= len) {
    const nl = psOutput.indexOf('\n', pos)
    const rawEnd = nl === -1 ? len : nl
    const start = skipWhitespace(psOutput, pos, rawEnd)
    const end = trimEndWhitespace(psOutput, start, rawEnd)
    pos = rawEnd + 1

    if (start >= end) {
      continue
    }

    cur.p = start | 0
    const pid = readUnsignedCol(psOutput, end, cur)
    const ppid = readUnsignedCol(psOutput, end, cur)
    const pgid = readUnsignedCol(psOutput, end, cur)
    const afterPgid = cur.p

    if (Number.isNaN(pid) || Number.isNaN(ppid) || Number.isNaN(pgid) || afterPgid >= end) {
      if (withStat) {
        throw new Error('Descendant process table is unreadable')
      }
      continue
    }

    if (withStat) {
      const tpgid = readSignedCol(psOutput, end, cur)
      const statStart = cur.p
      const statEnd = scanNonWhitespace(psOutput, statStart, end)
      const lstartStart = skipWhitespace(psOutput, statEnd, end)
      if (
        Number.isNaN(tpgid) ||
        statEnd <= statStart ||
        lstartStart <= statEnd ||
        !isNonDigitStart(psOutput, lstartStart, end) ||
        (termMask !== 0 && hasMaskedLineTerminator(psOutput, lstartStart, end, termMask)) ||
        !isValidWeekdayDate(psOutput, lstartStart, end)
      ) {
        throw new Error('Descendant process table is unreadable')
      }
      const startedAt = psOutput.slice(lstartStart, end)
      if (psOutput.charCodeAt(statStart) === 0x5a) {
        rows.push({ pid, ppid, pgid, tpgid, zombie: true, startedAt })
      } else {
        rows.push({ pid, ppid, pgid, tpgid, startedAt })
      }
      continue
    }

    // Optional tpgid followed by lstart starting with a non-digit.
    const tpgid = readSignedCol(psOutput, end, cur)
    if (!Number.isNaN(tpgid)) {
      const lstartStart = cur.p
      if (
        lstartStart < end &&
        isNonDigitStart(psOutput, lstartStart, end) &&
        (termMask === 0 || !hasMaskedLineTerminator(psOutput, lstartStart, end, termMask))
      ) {
        rows.push({ pid, ppid, pgid, tpgid, startedAt: psOutput.slice(lstartStart, end) })
        continue
      }
    }
    if (
      isNonDigitStart(psOutput, afterPgid, end) &&
      (termMask === 0 || !hasMaskedLineTerminator(psOutput, afterPgid, end, termMask))
    ) {
      rows.push({ pid, ppid, pgid, startedAt: psOutput.slice(afterPgid, end) })
    }
  }
  return rows
}
