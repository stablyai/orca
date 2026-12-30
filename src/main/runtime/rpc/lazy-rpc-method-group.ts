import {
  buildRegistry,
  type RpcAnyMethodDeclaration,
  type RpcMethod,
  type RpcStreamingMethod
} from './core'
import { withoutMethodsThisHostDoesNotServe } from './methods/terminal/session-terminal-scrollback'

export type LazyRpcMethodGroup<
  Methods extends readonly RpcAnyMethodDeclaration[] = readonly RpcAnyMethodDeclaration[]
> = {
  readonly matches: (methodName: string) => boolean
  readonly streamingNames?: readonly string[]
  readonly load: () => Promise<Methods>
}

export function prefixRpcMethodGroup<Methods extends readonly RpcAnyMethodDeclaration[]>(
  prefixes: readonly string[],
  load: () => Promise<Methods>,
  options?: { exactNames?: readonly string[]; streamingNames?: readonly string[] }
): LazyRpcMethodGroup<Methods> {
  const exact = options?.exactNames ? new Set(options.exactNames) : null
  return {
    matches: (name) =>
      (exact?.has(name) ?? false) || prefixes.some((prefix) => name.startsWith(prefix)),
    streamingNames: options?.streamingNames,
    load
  }
}

export class LazyRpcMethodLoader {
  readonly registry: Map<string, RpcMethod | RpcStreamingMethod>
  private readonly inflight = new Map<LazyRpcMethodGroup, Promise<void>>()

  constructor(
    methods: readonly RpcAnyMethodDeclaration[],
    private readonly groups: readonly LazyRpcMethodGroup[]
  ) {
    this.registry = new Map(buildRegistry(withoutMethodsThisHostDoesNotServe(methods)))
  }

  /** The registered method after loading its lazy group; null when no group or registry has it. */
  async loadMethod(methodName: string): Promise<RpcMethod | RpcStreamingMethod | null> {
    await this.ensureMethodLoaded(methodName)
    return this.registry.get(methodName) ?? null
  }

  /** Returns a load promise if an unregistered method belongs to a lazy group, else null. */
  ensureMethodLoaded(methodName: string): Promise<void> | null {
    if (this.registry.has(methodName) || this.groups.length === 0) {
      return null
    }
    const group = this.groups.find((entry) => entry.matches(methodName))
    if (!group) {
      return null
    }
    const existing = this.inflight.get(group)
    if (existing) {
      return existing
    }
    const loading = group
      .load()
      .then((methods) => {
        const built = buildRegistry(withoutMethodsThisHostDoesNotServe(methods))
        for (const [name, method] of built) {
          if (this.registry.has(name)) {
            throw new Error(`duplicate_rpc_method:${name}`)
          }
          this.registry.set(name, method)
        }
      })
      .catch((error: unknown) => {
        this.inflight.delete(group)
        throw error
      })
    this.inflight.set(group, loading)
    return loading
  }
}
