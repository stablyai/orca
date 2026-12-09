import { createHash } from 'node:crypto'
import { SessionIndexStore } from '../listing/session-index-store'
import type { PartialCatalogQuery } from '../listing/session-index-partial'
import { buildAiVaultServiceEnv } from './session-scanner-service-env'
import { aiVaultScanWork, trackAiVaultScanProgress } from '../scan-lifecycle/ai-vault-scan-progress'
import type { AiVaultScanWork } from '../../../shared/ai-vault/scanning/ai-vault-scan-progress'
import {
  aiVaultWslReaderPreparing,
  isAiVaultScanCancelledError,
  type AiVaultListResult
} from '../../../shared/ai-vault/contracts/ai-vault-types'
import { scanAiVaultSessions } from '../session-scanner'
import { readFile } from 'node:fs/promises'
import type {
  AiVaultServiceRequest,
  AiVaultServiceInit,
  AiVaultServiceChildMessage
} from './session-scanner-service-protocol'

export function createSessionScannerCatalog(
  init: AiVaultServiceInit,
  send: (message: AiVaultServiceChildMessage) => void
) {
  let catalogPath = init.sessionIndexPath
  const catalogVersion = init.sessionParseCache?.appVersion ?? ''
  let catalog: SessionIndexStore | undefined
  function sessionIndex() {
    if (!catalog && catalogPath) {
      catalog = new SessionIndexStore(catalogPath)
    }
    return catalog
  }
  async function scanReportingProgress(
    request: Extract<AiVaultServiceRequest, { operation: 'scan' }>,
    signal: AbortSignal
  ): Promise<{ result: AiVaultListResult; work: AiVaultScanWork | null }> {
    const stopProgress = trackAiVaultScanProgress(signal, (work) =>
      send({ type: 'progress', id: request.id, work })
    )
    try {
      const { catalog: mode, ...options } = request.options
      const scan = () => scanAiVaultSessions({ ...options, signal })
      const result = mode ? await indexedSessionList(mode, options, scan, signal) : await scan()
      return { result, work: aiVaultScanWork(signal) }
    } finally {
      stopProgress()
    }
  }

  async function indexedSessionList(
    mode: 'read' | 'reconcile',
    options: Extract<AiVaultServiceRequest, { operation: 'scan' }>['options'],
    scan: () => Promise<AiVaultListResult>,
    signal: AbortSignal
  ): Promise<AiVaultListResult> {
    let scope = ''
    let partialQuery: (() => PartialCatalogQuery) | undefined
    let index: SessionIndexStore | undefined
    let ticket: number | undefined
    if (!catalogPath) {
      return scan()
    }
    try {
      const revision = await readFile(`${catalogPath}.revision`, 'utf8').catch((error: unknown) => {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
          return 'initial'
        }
        throw error
      })
      const env = buildAiVaultServiceEnv()
      const scopeKey = (query: typeof options) =>
        createHash('sha256')
          .update(JSON.stringify([catalogVersion, revision, env, query]))
          .digest('hex')
      scope = scopeKey(options)
      partialQuery = () => {
        const fullScopes = new Set<string>()
        const projectScopes = new Set<string>()
        for (const scopePaths of [options.scopePaths, [], undefined]) {
          for (const scopeOnly of [undefined, false]) {
            const key = scopeKey({ ...options, scopePaths, scopeOnly })
            fullScopes.add(key)
            if (scopePaths === options.scopePaths || !options.scopePaths?.length) {
              projectScopes.add(key)
            }
          }
        }
        fullScopes.delete(scope)
        return { ...options, fullScopes: [...fullScopes], projectScopes: [...projectScopes] }
      }
      index = sessionIndex()
      if (mode === 'read') {
        const cached = index?.read(scope)
        if (cached) {
          return cached
        }
      }
    } catch (error) {
      console.warn('[ai-vault] session index read failed', error)
    }
    try {
      ticket = index?.beginScan(scope)
    } catch (error) {
      console.warn('[ai-vault] session index scan ticket unavailable', error)
    }
    try {
      const result = await scan()
      if (index && ticket !== undefined && !signal.aborted && !aiVaultWslReaderPreparing(result)) {
        try {
          const recorded = index.record(
            scope,
            result,
            ticket,
            result.issues.length ? partialQuery?.() : undefined
          )
          ticket = undefined
          return recorded
        } catch (error) {
          if (isAiVaultScanCancelledError(error)) {
            throw error
          }
          console.warn('[ai-vault] session index write failed', error)
        }
      }
      return result
    } finally {
      if (ticket !== undefined) {
        try {
          index?.releaseScan(ticket)
        } catch (error) {
          console.warn('[ai-vault] session index scan ticket cleanup failed', error)
        }
      }
    }
  }

  return {
    scanReportingProgress,
    close: () => catalog?.close(),
    invalidate: () => {
      try {
        sessionIndex()?.invalidate()
      } catch (error) {
        console.warn('[ai-vault] session index invalidation failed', error)
        catalog?.close()
        catalog = undefined
        catalogPath = undefined
      }
    }
  }
}
