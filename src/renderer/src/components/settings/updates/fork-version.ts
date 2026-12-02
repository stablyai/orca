export type ForkVersionInfo = {
  /** Upstream Orca base release version (e.g. "1.4.287"). */
  orcaVersion: string
  /** Formatted Gent UTC build timestamp (e.g. "2026-12-02 11:06 UTC"). */
  gentVersion: string
  /** Raw app.getVersion() string (e.g. "1.4.287-fork.202612021106"). */
  raw: string
}

const FORK_VERSION_RE = /^(\d+\.\d+\.\d+)-fork\.(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})$/

/** Parse a Gent fork version (`<orca>-fork.<YYYYMMDDHHMM>`) into its Gent build and upstream Orca base. */
export function parseForkVersion(version: string | null): ForkVersionInfo | null {
  if (!version) {
    return null
  }
  const match = version.match(FORK_VERSION_RE)
  if (!match) {
    return null
  }
  const [, orcaVersion, y, mo, d, h, mi] = match
  const year = Number(y)
  const month = Number(mo)
  const day = Number(d)
  const hour = Number(h)
  const minute = Number(mi)
  const parsed = new Date(Date.UTC(year, month - 1, day, hour, minute))
  // Round-trip components because Date.UTC normalizes impossible dates (e.g. Feb 30).
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== day ||
    parsed.getUTCHours() !== hour ||
    parsed.getUTCMinutes() !== minute
  ) {
    return null
  }
  return {
    orcaVersion,
    gentVersion: `${y}-${mo}-${d} ${h}:${mi} UTC`,
    raw: version
  }
}
