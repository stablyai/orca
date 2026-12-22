export type GuardedFileOptions = {
  mode?: number
  credential?: boolean
  onStaged?: (
    temporaryPath: string,
    markAborted: () => void
  ) => {
    commit(): void
    rollback(): void
    published?(): void
  }
}
