import type { RuntimeCapability } from '../../../../shared/remote-runtime/protocol/protocol-version'
import {
  MAX_RUNTIME_CLIENT_CAPABILITIES,
  MAX_RUNTIME_CLIENT_CAPABILITY_LENGTH
} from '../../../../shared/rpc-contract/host-management/runtime-client-capabilities-params'

export function parseRuntimeClientCapabilities(value: unknown): readonly RuntimeCapability[] {
  if (!Array.isArray(value) || value.length > MAX_RUNTIME_CLIENT_CAPABILITIES) {
    return []
  }
  const capabilities = value.filter(
    (capability): capability is RuntimeCapability =>
      typeof capability === 'string' &&
      capability.length > 0 &&
      capability.length <= MAX_RUNTIME_CLIENT_CAPABILITY_LENGTH
  )
  return capabilities.length === value.length ? capabilities : []
}

/** A connection owns support evidence; stream encodings still use their opening snapshot. */
export class RuntimeClientCapabilities {
  private capabilities: readonly RuntimeCapability[] = []
  private readonly observers = new Set<(previous: readonly RuntimeCapability[]) => void>()

  get current(): readonly RuntimeCapability[] {
    return this.capabilities
  }

  replace(value: unknown): void {
    const next = parseRuntimeClientCapabilities(value)
    if (
      new Set(next).size === new Set(this.capabilities).size &&
      next.every((capability) => this.capabilities.includes(capability))
    ) {
      return
    }
    const previous = this.capabilities
    this.capabilities = next
    for (const observer of this.observers) {
      try {
        observer(previous)
      } catch (error) {
        console.warn('[runtime] capability observer failed', error)
      }
    }
  }

  dispose(): void {
    this.observers.clear()
  }

  observe(observer: (previous: readonly RuntimeCapability[]) => void): () => void {
    this.observers.add(observer)
    return () => {
      this.observers.delete(observer)
    }
  }
}
