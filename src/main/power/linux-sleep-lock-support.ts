import { runProcess } from '@topo/process-host'

// Older logind ignores a sleep lock held by the same user, so only holding the display stops an idle suspend there.
const OWN_LOCK_OBEYED_SINCE = 257

let obeyed: Promise<boolean> | null = null

/** Whether Topo's systemd-inhibit lock alone keeps this Linux computer awake; a failed check is asked again. */
export function isOwnSleepLockObeyed(): Promise<boolean> {
  obeyed ??= runProcess({
    program: 'systemd-inhibit',
    args: ['--version'],
    timeoutMs: 5_000,
    maxOutputBytes: 4_096
  })
    .then(({ stdout }) => /^systemd (\d+)/.exec(stdout)?.[1])
    .catch(() => undefined)
    .then((version) => {
      if (!version) {
        obeyed = null
      }
      return Number(version ?? 0) >= OWN_LOCK_OBEYED_SINCE
    })
  return obeyed
}
