/**
 * When `gh` or `glab` last answered from the default WSL distro because Windows has none. Only the
 * daily WSL event reads it: an empty file per CLI whose time is the answer, as the event is often
 * sent at launch, before this run has used either.
 */
import { stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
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
  void writeFile(markerPath(cli), '').catch(() => {})
}

export function wasDefaultWslCliUsedLately(cli: HostedCli, now = Date.now()): Promise<boolean> {
  return stat(markerPath(cli)).then(
    ({ mtimeMs }) => now - mtimeMs < RECENT_MS,
    () => false
  )
}
