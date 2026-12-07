import type {
  AiMemoryProviderDescriptor,
  AiMemoryProviderId
} from '../../shared/ai-memory/ai-memory-types'
import type { AiMemoryProvider } from './ai-memory-provider'
import { AkitaAiMemoryProvider } from './providers/akita-ai-memory-provider'

export const DEFAULT_AI_MEMORY_PROVIDER_ID: AiMemoryProviderId = 'akita-ai-memory'

const providers = new Map<AiMemoryProviderId, AiMemoryProvider>()
let defaultsRegistered = false

function ensureDefaultProviders(): void {
  if (defaultsRegistered) {
    return
  }
  defaultsRegistered = true
  registerAiMemoryProvider(new AkitaAiMemoryProvider())
}

export function registerAiMemoryProvider(provider: AiMemoryProvider): void {
  providers.set(provider.descriptor.id, provider)
}

export function getAiMemoryProvider(id: AiMemoryProviderId): AiMemoryProvider {
  ensureDefaultProviders()
  const found = providers.get(id)
  if (!found) {
    throw new Error(`Unknown AI Memory provider: ${id}`)
  }
  return found
}

export function listAiMemoryProviders(): AiMemoryProviderDescriptor[] {
  ensureDefaultProviders()
  return Array.from(providers.values(), (provider) => provider.descriptor)
}

export function hasAiMemoryProvider(id: AiMemoryProviderId): boolean {
  ensureDefaultProviders()
  return providers.has(id)
}
