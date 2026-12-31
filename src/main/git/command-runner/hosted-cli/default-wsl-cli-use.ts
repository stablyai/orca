/**
 * When `gh` or `glab` last answered from the default WSL distro because Windows has none. Only the
 * daily WSL event reads it: an empty file per CLI whose time is the answer, as the event is often
 * sent at launch, before this run has used either.
 */
import { stat, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { getOrcaUserDataPath } from '../../../codex/configuration/homes/codex-home-path-resolution'

type HostedCli = 'gh' | 'glab'

const DAY_MS = 24 * 60 * 60 * 1000
const RECENT_MS = 7 * DAY_MS
const notedAt = new Map<HostedCli, number>()

const markerPath = (cli: HostedCli): string =>
  join(getOrcaUserDataPath(), `${cli}-from-default-distro`)

export function noteDefaultWslCliUsed(cli: HostedCli, now = Date.now()): void {
  if (now - (notedAt.get(cli) ?? 0) < DAY_MS) {
    return
  }
  notedAt.set(cli, now)
  const path = markerPath(cli)
  const time = new Date(now)
  // Emptying an empty file needn't change its time.
  void writeFile(path, '')
    .then(() => utimes(path, time, time))
    // Not noted, so the next use tries again.
    .catch(() => notedAt.delete(cli))
}

/** Undefined when the file can't be read: a wrong "no" would count this install as done with it. */
export function wasDefaultWslCliUsedLately(
  cli: HostedCli,
  now = Date.now()
): Promise<boolean | undefined> {
  return stat(markerPath(cli)).then(
    ({ mtimeMs }) => now - mtimeMs < RECENT_MS,
    (error: unknown) => (isDefinitiveAbsence(error) ? false : undefined)
  )
}
