import type { Query } from '@tanstack/react-query'
import type { PersistedQuery } from '@tanstack/query-persist-client-core'
import type * as z from 'zod'
import { FencedQueryRecords } from '../device-store/fenced-query-records'
import {
  decodeStoredQuery,
  orcaQueryStoreKey,
  type OrcaQueryStoreBackend
} from '../device-store/query-storage'

export type FencedQueryDecision<T> =
  | { kind: 'none' }
  | { kind: 'delete'; identity: string }
  | { kind: 'write'; identity: string; data: () => T; updatedAt: number }

export function createFencedHostQueryPersistence(backend: OrcaQueryStoreBackend, maxAgeMs: number) {
  const records = new FencedQueryRecords(backend)
  return {
    persist(key: string, query: Query, decide: (data: unknown) => FencedQueryDecision<unknown>) {
      const decision = decide(query.state.data)
      if (decision.kind === 'none') {
        return
      }
      const { state, queryHash, queryKey } = query
      const record =
        decision.kind === 'write'
          ? () => ({
              buster: '',
              queryHash,
              queryKey,
              state: {
                ...state,
                data: decision.data(),
                dataUpdatedAt: decision.updatedAt,
                error: null,
                fetchFailureReason: null
              }
            })
          : null
      records.change(key, decision.identity, record)
    },
    retire: (key: string) => records.change(key, 'retired', null),
    async restore(args: {
      key: string
      hash: string
      schema: z.ZodType<unknown, unknown>
      after: Promise<void>
      install: (record: PersistedQuery) => void
    }) {
      const { key, hash, schema, after, install } = args
      const generation = records.generation(key)
      const read = await after.then(() => backend.read([orcaQueryStoreKey(key)])).catch(() => null)
      const value = read?.status === 'ok' ? read.values[0] : null
      if (value == null || !records.isCurrent(key, generation)) {
        return
      }
      try {
        const record = decodeStoredQuery(value)
        if (
          record.buster !== '' ||
          record.queryHash !== hash ||
          !Number.isFinite(record.state?.dataUpdatedAt) ||
          Date.now() - record.state.dataUpdatedAt > maxAgeMs
        ) {
          records.change(key, 'absent', null, generation)
          return
        }
        const data = schema.parse(record.state.data)
        if (records.isCurrent(key, generation)) {
          install({ ...record, state: { ...record.state, data } })
        }
      } catch {
        records.change(key, 'absent', null, generation)
      }
    },
    flush: () => records.flush(),
    stop: () => records.stop()
  }
}
