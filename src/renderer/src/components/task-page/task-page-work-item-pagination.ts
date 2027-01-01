/** Inclusive updatedAt cursors preserve timestamp ties; dedup boundary rows and backfill full display pages, flushing partials on exhaustion/stall. */

/** Key selection by request fields and resolved timestamp-free source context so fresh repo arrays cannot reset pagination mid-click. */
export function buildSelectedReposKey<
  T extends {
    id: string
    path: string
    connectionId?: string | null
    executionHostId?: string | null
  }
>(repos: readonly T[], sourceContextFor: (repo: T) => unknown): string {
  return repos
    .map(
      (r) =>
        `${r.id}|${r.path}|${r.connectionId ?? ''}|${r.executionHostId ?? ''}|${JSON.stringify(
          sourceContextFor(r)
        )}`
    )
    .join(',')
}
