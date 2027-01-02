import type { AiVaultSearchStatus } from '#shared/ai-vault/search/ai-vault-search-types'
import { unavailableSessionSearchStatus } from '#shared/ai-vault/search/ai-vault-search-client'
import {
  reconcileSessionSearchInService,
  searchSessionsInService,
  sessionSearchStatusInService
} from '../ai-vault/scan-service/session-scanner-service-spawn'
import type { SessionSearchService } from './session-search-service'

function startReconcile(run: () => Promise<void>): Promise<void> {
  try {
    return Promise.resolve(run())
  } catch (error) {
    return Promise.reject(error)
  }
}

/** Forward to the database-owning child, preserving query failures for the caller. */
export function createChildSessionSearchService(
  calls = {
    search: searchSessionsInService,
    status: sessionSearchStatusInService,
    reconcile: reconcileSessionSearchInService
  }
): SessionSearchService {
  let inFlightReconcile: Promise<void> | null = null
  return {
    search: (request, hostScope) => calls.search(request, hostScope),
    status: async (): Promise<AiVaultSearchStatus> => {
      try {
        return await calls.status()
      } catch {
        return unavailableSessionSearchStatus()
      }
    },
    reconcile: () => {
      if (!inFlightReconcile) {
        const pending = startReconcile(() => calls.reconcile()).finally(() => {
          if (inFlightReconcile === pending) {
            inFlightReconcile = null
          }
        })
        // Observe late rejections when all callers already timed out before settlement.
        void pending.catch(() => undefined)
        inFlightReconcile = pending
      }
      return inFlightReconcile
    }
  }
}
