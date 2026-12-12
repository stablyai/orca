import type { EarlierOperationsResult } from '../../../src/shared/rpc-contract/structured-agent-session/structured-agent-session-send-recorded-params'
import { callAgentSession } from '../session/native-chat/agent-session/mobile-structured-agent-session-rpc'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { BotGroupJournalLookup } from '../../../src/shared/bots/bot-group'
import { hasRuntimeRpcErrorCode } from '../../../src/shared/remote-runtime/rpc/runtime-rpc-error-code'
import type { OlderPagePhase } from '../session/native-chat/transcript/ingestion/use-mobile-older-page-loader'

// Keep the client read budget local rather than importing host-only schema initializers.
const EARLIER_OPERATIONS_BATCH_SIZE = 128
const PAGING_RETRIES = 3
const LEGACY_PAGE_READS = 3

export function createMobileBotGroupPagingRetry(): {
  client: RpcClient | null
  key: string
  beforeSequence: number | undefined
  lookupFailures: number
  historyFailures: number
  legacyReads: number
  legacy: boolean
  readGeneration: number | null
} {
  return {
    client: null,
    key: '',
    beforeSequence: undefined,
    lookupFailures: 0,
    historyFailures: 0,
    legacyReads: 0,
    legacy: false,
    readGeneration: null
  }
}

export function botGroupPagingRequest(
  operationIds: readonly string[],
  journal: BotGroupJournalLookup & ((id: string) => readonly unknown[]),
  holdsQueuedMessage: (id: string) => boolean
): { admitted: boolean; missingKey: string } {
  let admitted = false
  const missing: string[] = []
  for (const id of operationIds) {
    if (journal(id).length > 0 || holdsQueuedMessage(id)) {
      continue
    }
    const { submission } = journal.readOperation(id)
    if (submission?.dispatchState === 'accepted') {
      admitted = true
    }
    if (submission === undefined || submission.dispatchState === 'accepted') {
      missing.push(id)
    }
  }
  return { admitted, missingKey: missing.join('\n') }
}

export function loadEarlierMobileBotGroupOperation(args: {
  client: RpcClient
  sessionId: string
  admitted: boolean
  missingKey: string
  beforeSequence: number | undefined
  epoch: string | null
  enabled: boolean
  sourceIdentity?: string
  phase: OlderPagePhase | undefined
  olderPagesGeneration: number
  retry: ReturnType<typeof createMobileBotGroupPagingRetry>
  loadEarlier: () => void
}): (() => void) | undefined {
  const retry = args.retry
  if (!args.enabled) {
    retry.key = ''
    return
  }
  const key = JSON.stringify([args.sourceIdentity, args.sessionId, args.epoch, args.missingKey])
  if (retry.client !== args.client || retry.key !== key) {
    Object.assign(retry, createMobileBotGroupPagingRetry(), { client: args.client, key })
  }
  if (retry.beforeSequence !== args.beforeSequence) {
    retry.beforeSequence = args.beforeSequence
    retry.lookupFailures = 0
    retry.historyFailures = 0
    retry.readGeneration = null
  }
  if (args.phase === 'loading' || args.phase === 'unavailable') {
    return
  }
  if (!args.admitted && (args.beforeSequence === undefined || !args.missingKey)) {
    return
  }
  let current = true
  let timer: ReturnType<typeof setTimeout> | undefined
  const schedule = (attempt: number, run: () => void): void => {
    timer = setTimeout(
      () => {
        timer = undefined
        if (current) {
          run()
        }
      },
      500 * 2 ** (attempt - 1)
    )
  }
  const read = (): void => {
    if (current) {
      retry.readGeneration = args.olderPagesGeneration
      args.loadEarlier()
      if (args.phase === 'failed') {
        retryHistory()
      }
    }
  }
  const readLegacy = (): void => {
    if (retry.legacyReads < LEGACY_PAGE_READS) {
      retry.legacyReads += 1
      read()
    }
  }
  const lookup = async (beforeSequence: number): Promise<void> => {
    try {
      const found = await hasEarlierMobileBotGroupOperation({
        ...args,
        beforeSequence,
        operationIds: args.missingKey.split('\n'),
        isCurrent: () => current
      })
      if (current && found) {
        retry.lookupFailures = 0
        read()
      }
    } catch (error) {
      if (!current) {
        return
      }
      if (hasRuntimeRpcErrorCode(error, 'method_not_found')) {
        retry.legacy = true
        readLegacy()
      } else if (retry.lookupFailures < PAGING_RETRIES) {
        const attempt = retry.lookupFailures + 1
        schedule(attempt, () => {
          retry.lookupFailures = attempt
          void lookup(beforeSequence)
        })
      }
    }
  }
  const run = (): void => {
    if (args.admitted) {
      read()
    } else if (retry.legacy) {
      readLegacy()
    } else if (args.beforeSequence !== undefined) {
      void lookup(args.beforeSequence)
    }
  }
  const retryHistory = (): void => {
    if (retry.historyFailures < PAGING_RETRIES) {
      const attempt = retry.historyFailures + 1
      schedule(attempt, () => {
        retry.historyFailures = attempt
        run()
      })
    }
  }
  if (args.phase === 'failed') {
    retryHistory()
  } else if (retry.readGeneration !== args.olderPagesGeneration) {
    run()
  }
  return () => {
    current = false
    clearTimeout(timer)
  }
}

async function hasEarlierMobileBotGroupOperation(args: {
  client: RpcClient
  sessionId: string
  operationIds: readonly string[]
  beforeSequence: number
  epoch: string | null
  isCurrent: () => boolean
}): Promise<boolean> {
  for (let offset = 0; offset < args.operationIds.length; offset += EARLIER_OPERATIONS_BATCH_SIZE) {
    if (!args.isCurrent()) {
      return false
    }
    const result = await callAgentSession<EarlierOperationsResult>(
      args.client,
      'agentSession.earlierOperations',
      {
        sessionId: args.sessionId,
        operationIds: args.operationIds.slice(offset, offset + EARLIER_OPERATIONS_BATCH_SIZE),
        beforeSequence: args.beforeSequence,
        ...(args.epoch ? { epoch: args.epoch } : {})
      }
    )
    if (!args.isCurrent()) {
      return false
    }
    const sequence = result?.earliestSequence
    if (
      typeof sequence === 'number' &&
      Number.isSafeInteger(sequence) &&
      sequence > 0 &&
      sequence < args.beforeSequence
    ) {
      return true
    }
  }
  return false
}
