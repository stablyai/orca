import { formatFileSize } from '../../../shared/text/format-bytes'

// Counted from the capacity column, as a file system name can hold spaces.
const DF_AVAILABLE = /\s\d+\s+\d+\s+(\d+)\s+(?:\d+%|-)(?:\s|$)/u

/** Read the shared GNU/BSD/BusyBox df -Pk available-KB column. */
export function dfAvailableKb(line: string | undefined): number | null {
  const available = line ? DF_AVAILABLE.exec(line)?.[1] : undefined
  return available === undefined ? null : Number(available)
}

export function formatKb(kb: number): string {
  return formatFileSize(kb * 1024)
}
