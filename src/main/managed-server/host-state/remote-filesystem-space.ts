import { formatFileSize } from '../../../shared/text/format-bytes'

/** Read the shared GNU/BSD/BusyBox df -Pk available-KB column. */
export function dfAvailableKb(line: string | undefined): number | null {
  const available = line?.trim().split(/\s+/u)[3]
  return available && /^\d+$/u.test(available) ? Number(available) : null
}

export function formatKb(kb: number): string {
  return formatFileSize(kb * 1024)
}
