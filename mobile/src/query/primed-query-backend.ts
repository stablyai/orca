import type { OrcaQueryStoreBackend } from '../device-store/query-storage'

// The boot read fetches every first-paint key in one store call; each key's later getItem takes its value once.
export function createPrimedQueryBackend(backend: OrcaQueryStoreBackend) {
  const primed = new Map<string, string | null>()
  return {
    async prime(keys: readonly string[]): Promise<void> {
      if (keys.length === 0) {
        return
      }
      const read = await backend.read(keys)
      if (read.status === 'ok') {
        keys.forEach((key, at) => primed.set(key, read.values[at] ?? null))
      }
    },
    backend: {
      hostId: backend.hostId,
      read: async (keys: readonly string[]) => {
        const [key] = keys
        if (keys.length === 1 && key !== undefined && primed.has(key)) {
          const value = primed.get(key) ?? null
          primed.delete(key)
          return { status: 'ok' as const, values: [value] }
        }
        return backend.read(keys)
      },
      write: (ops: readonly { readonly key: string; readonly value: string | null }[]) => {
        for (const op of ops) {
          primed.delete(op.key)
        }
        return backend.write(ops)
      }
    } satisfies OrcaQueryStoreBackend
  }
}
