import { createHash } from 'node:crypto'
import { SessionIndexStore } from '../listing/session-index-store'
import { buildAiVaultServiceEnv } from './session-scanner-service-env'
import { aiVaultScanWork, trackAiVaultScanProgress } from '../scan-lifecycle/ai-vault-scan-progress'
import type { AiVaultScanWork } from '../../../shared/ai-vault/scanning/ai-vault-scan-progress'
import type { AiVaultListResult } from '../../../shared/ai-vault/contracts/ai-vault-types'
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
      scope = createHash('sha256')
        .update(JSON.stringify([catalogVersion, revision, buildAiVaultServiceEnv(), options]))
        .digest('hex')
      index = sessionIndex()
      if (mode === 'read') {
        const cached = index?.read(scope)
        if (cached) {
          return cached
        }
      }
    } catch (error) {
      console.warn('[ai-vault] session index read failed', error)
      try {
        index?.invalidate(scope)
      } catch {
        index = undefined
      }
    }
    try {
      ticket = index?.beginScan()
    } catch (error) {
      console.warn('[ai-vault] session index scan ticket unavailable', error)
    }
    const result = await scan()
    if (index && ticket !== undefined && !signal.aborted) {
      try {
        return index.record(scope, result, ticket)
      } catch (error) {
        console.warn('[ai-vault] session index write failed', error)
      }
    }
    return result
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
