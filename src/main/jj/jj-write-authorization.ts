/**
 * Whether this host may write to a jj repo for Orca (Refresh today; commits, workspaces and
 * publishing later). Only the host's own `experimentalJujutsu` setting allows it; a missing or
 * unreadable setting means no. Workspace authorization is checked separately, as for any request.
 */
export function jjWritesEnabled(
  readSettings: (() => { experimentalJujutsu?: boolean } | null | undefined) | undefined
): boolean {
  try {
    return readSettings?.()?.experimentalJujutsu === true
  } catch {
    return false
  }
}
