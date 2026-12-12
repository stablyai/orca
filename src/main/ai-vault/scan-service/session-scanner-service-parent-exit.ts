// A killed or updated app leaves no owner to stop this child, and its shutdown can wait on parent-only work forever.
export const AI_VAULT_SERVICE_PARENT_GONE_EXIT_MS = 5_000

export function exitAfterParentGone(args: {
  shutdown: () => Promise<void>
  exit?: (code: number) => void
  graceMs?: number
}): void {
  const exit = args.exit ?? ((code: number): void => process.exit(code))
  let finished = false
  let timer: NodeJS.Timeout | undefined
  const finish = (): void => {
    if (finished) {
      return
    }
    finished = true
    clearTimeout(timer)
    exit(0)
  }
  timer = setTimeout(finish, args.graceMs ?? AI_VAULT_SERVICE_PARENT_GONE_EXIT_MS)
  timer.unref?.()
  void args.shutdown().then(finish, finish)
}
