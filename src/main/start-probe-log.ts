// Debug branch only: what the window reads at start, in order. Never merge.
export function startProbeLog(step: string, value: unknown): void {
  console.log(`[start-probe] ${new Date().toISOString()} ${step} ${JSON.stringify(value)}`)
}

export function probeFiles(session: {
  openFilesByWorktree?: Record<
    string,
    readonly {
      filePath: string
      dirtyDraftContent?: string
      runtimeEnvironmentId?: string | null
    }[]
  >
}): unknown {
  return Object.entries(session.openFilesByWorktree ?? {}).map(([key, files]) => [
    key.slice(-24),
    files.map((file) => [
      file.filePath.slice(-14),
      file.dirtyDraftContent?.slice(-14) ?? null,
      file.runtimeEnvironmentId?.slice(0, 8) ?? null
    ])
  ])
}
