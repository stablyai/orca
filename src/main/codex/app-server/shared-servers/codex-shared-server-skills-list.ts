import {
  CODEX_SKILLS_LIST_METHOD,
  codexSkillListHasErrors
} from '../../structured/catalog/codex-skill-list'
import { CodexAppServerTimeoutError } from '../codex-app-server-session'

const MAX_SETTLED_CWDS = 128

export type CodexForcedSkillsListOptions = {
  /** Remaining wait budget for this caller; null means untimed. */
  timeoutMs: number | null
  /** False once the caller timed out or its lease closed. */
  isActive: () => boolean
}

/** Returns the target cwd when a request is a single-folder forced skills/list that can be safely coalesced. */
export function coalescibleForcedSkillsListCwd(
  method: string,
  params: Record<string, unknown> | undefined
): string | null {
  if (method !== CODEX_SKILLS_LIST_METHOD || !params || params.forceReload !== true) {
    return null
  }
  for (const key of Object.keys(params)) {
    if (key !== 'cwds' && key !== 'forceReload') {
      return null
    }
  }
  const { cwds } = params
  return Array.isArray(cwds) &&
    cwds.length === 1 &&
    typeof cwds[0] === 'string' &&
    cwds[0].length > 0
    ? cwds[0]
    : null
}

/** Coalesces forced skills/list requests per shared server and cwd across leases for one skills/changed generation. */
export class CodexSharedServerSkillsList {
  private generation = 0
  private disposed = false
  private readonly inFlight = new Map<string, { generation: number; promise: Promise<unknown> }>()
  private readonly settled = new Map<string, { generation: number; answer: unknown }>()
  private readonly listeners = new Set<() => void>()

  onChanged(listener: () => void): () => void {
    if (this.disposed) {
      return () => undefined
    }
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  noteChanged(): void {
    this.generation += 1
    this.settled.clear()
    for (const listener of Array.from(this.listeners)) {
      try {
        listener()
      } catch {
        // Isolate sibling leases on shared server notification.
      }
    }
  }

  async requestForced(
    cwd: string,
    run: (timeoutMs: number | null) => Promise<unknown>,
    options?: CodexForcedSkillsListOptions
  ): Promise<unknown> {
    const deadline =
      options && options.timeoutMs !== null ? performance.now() + options.timeoutMs : null
    for (;;) {
      const currentGeneration = this.generation
      if (currentGeneration > 0) {
        const cached = this.settled.get(cwd)
        if (cached && cached.generation === currentGeneration) {
          this.settled.delete(cwd)
          this.settled.set(cwd, cached)
          return cached.answer
        }
      }
      const active = this.inFlight.get(cwd)
      if (active && active.generation === currentGeneration) {
        try {
          return await active.promise
        } catch (error) {
          // A joiner whose own deadline has budget left retries if the older transport timed out.
          if (
            !this.disposed &&
            error instanceof CodexAppServerTimeoutError &&
            options?.isActive() &&
            (deadline === null || deadline - performance.now() > 0)
          ) {
            continue
          }
          throw error
        }
      }
      const remaining = deadline === null ? null : Math.max(1, deadline - performance.now())
      const promise = run(remaining).then(
        (answer) => {
          if (this.inFlight.get(cwd)?.promise === promise) {
            this.inFlight.delete(cwd)
          }
          if (
            !this.disposed &&
            currentGeneration > 0 &&
            this.generation === currentGeneration &&
            !codexSkillListHasErrors(answer, cwd)
          ) {
            this.settled.delete(cwd)
            this.settled.set(cwd, { generation: currentGeneration, answer })
            while (this.settled.size > MAX_SETTLED_CWDS) {
              const oldest = this.settled.keys().next().value
              if (typeof oldest !== 'string') {
                break
              }
              this.settled.delete(oldest)
            }
          }
          return answer
        },
        (error: unknown) => {
          if (this.inFlight.get(cwd)?.promise === promise) {
            this.inFlight.delete(cwd)
          }
          throw error
        }
      )
      this.inFlight.set(cwd, { generation: currentGeneration, promise })
      return await promise
    }
  }

  clear(): void {
    this.disposed = true
    this.generation += 1
    this.inFlight.clear()
    this.settled.clear()
    this.listeners.clear()
  }
}
