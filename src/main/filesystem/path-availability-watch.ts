import { unwatchFile, watchFile, type Stats } from 'node:fs'
import { stat } from 'node:fs/promises'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'

export function isUnavailablePathError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code
  return isDefinitiveAbsence(error) || code === 'ENODEV' || code === 'ENXIO' || code === 'ESTALE'
}

const PATH_AVAILABILITY_POLL_MS = 5_000

/** Watch only a path already found unavailable. The first stat closes the mount-before-watch gap. */
export function watchForPathAvailability(
  path: string,
  onAvailable: () => void,
  accepts: (stats: Stats) => boolean = () => true
): () => void {
  let disposed = false
  const stop = (): void => {
    if (!disposed) {
      disposed = true
      unwatchFile(path, onStat)
    }
  }
  const onStat = (stats: Stats): void => {
    if (!disposed && stats.mode !== 0 && accepts(stats)) {
      stop()
      onAvailable()
    }
  }
  watchFile(path, { persistent: false, interval: PATH_AVAILABILITY_POLL_MS }, onStat)
  void stat(path).then(onStat, () => {})
  return stop
}
