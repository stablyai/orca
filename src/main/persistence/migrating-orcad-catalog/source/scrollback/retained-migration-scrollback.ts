/** Scrollback files kept for unfinished migrations, so closing a tab cannot break a retried transfer. */
export class RetainedMigrationScrollback {
  private readonly refsByMigrationId = new Map<string, ReadonlySet<string>>()

  /** Every kept file. */
  get refs(): ReadonlySet<string> {
    return new Set([...this.refsByMigrationId.values()].flatMap((refs) => [...refs]))
  }

  isRetaining(migrationId: string): boolean {
    return this.refsByMigrationId.has(migrationId)
  }

  retain(migrationId: string, refs: Iterable<string>): void {
    this.refsByMigrationId.set(migrationId, new Set(refs))
  }

  /** Lets go of every migration not pending any more, returning the files it kept for them. */
  releaseFinished(pendingIds: ReadonlySet<string>): string[] {
    const finished = [...this.refsByMigrationId].filter(([id]) => !pendingIds.has(id))
    for (const [migrationId] of finished) {
      this.refsByMigrationId.delete(migrationId)
    }
    return finished.flatMap(([, refs]) => [...refs])
  }
}
