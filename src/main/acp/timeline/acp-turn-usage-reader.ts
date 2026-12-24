import type { AcpDialect, AcpTurnEnding } from '../acp-dialects/acp-dialect'

/** Disk billing is optional; settle the turn without it rather than wait on a stalled mount. */
const TURN_USAGE_READ_TIMEOUT_MS = 1000

/** Shared across translators so a replaced translator cannot add another stalled read. */
const activeReads = new Set<string>()

/** Single-flight, abortable read of a turn's on-disk billing. */
export class AcpTurnUsageReader {
  private usageRead: { controller: AbortController; pending: Promise<unknown> } | null = null

  constructor(
    private readonly dialect: AcpDialect,
    private readonly providerSessionId: string,
    private readonly launchEnv?: Readonly<Record<string, string>>
  ) {}

  get available(): boolean {
    return this.dialect.turnUsage !== undefined
  }

  abort(): void {
    this.usageRead?.controller.abort()
  }

  /** Read the turn's billing without blocking settlement; failures and stalls stay silent. */
  async read(since: number): Promise<AcpTurnEnding['turnUsage']> {
    const read = this.dialect.turnUsage
    if (!read || this.usageRead || activeReads.has(this.providerSessionId)) {
      return undefined
    }
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => {
        controller.abort()
        resolve(undefined)
      }, TURN_USAGE_READ_TIMEOUT_MS)
      timer.unref?.()
    })
    const aborted = new Promise<undefined>((resolve) => {
      controller.signal.addEventListener('abort', () => resolve(undefined), { once: true })
    })
    let pending: Promise<AcpTurnEnding['turnUsage']>
    try {
      pending = Promise.resolve(
        read(this.providerSessionId, this.launchEnv, { since, signal: controller.signal })
      ).catch(() => undefined)
    } catch {
      pending = Promise.resolve(undefined)
    }
    const entry: { controller: AbortController; pending: Promise<unknown> } = {
      controller,
      pending: Promise.resolve(undefined)
    }
    activeReads.add(this.providerSessionId)
    entry.pending = pending.finally(() => {
      activeReads.delete(this.providerSessionId)
      if (this.usageRead === entry) {
        this.usageRead = null
      }
    })
    this.usageRead = entry
    try {
      return await Promise.race([pending, timeout, aborted])
    } catch {
      return undefined
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer)
      }
    }
  }
}
