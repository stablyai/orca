import { isAbsolute } from 'node:path'
import { splitWorktreeIdForFilesystem } from '../../../../shared/worktree/id'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { activeProviderContext } from '../../../../shared/agent-session/conversation-context/agent-session-provider-context'
import { isLegacyAgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { createAtRestHistorySink } from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-at-rest-history-sink'
import { runHistoryCatchUp } from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up'
import type { StructuredAgentSessionGoneRun } from '../../../native-chat/agent-session-wire/host/structured-agent-session-conversation-open'
import {
  buildAtRestHistoryIdentityKey,
  createAtRestHistorySourceCache,
  isAtRestHistoryProofEqual,
  isAtRestHistoryProofRegressed,
  type AtRestHistoryFileProof
} from '../../../native-chat/agent-session-wire/host/structured-agent-session-at-rest-history-source'
import { piConversationFiles } from '../launch/pi-session-header'
import { PI_AT_REST_MAX_BYTES, readPiTree } from './rpc-history-file'
import { completePiTail, createPiHistoryImportPlan, piBranchInTree } from './rpc-history-import'
import {
  decodePiHistoryClaim,
  piHistoryBoundary,
  readPiHistoryJournalView
} from './rpc-history-journal-view'

export function createPiAtRestHistoryReconciler() {
  const cache = createAtRestHistorySourceCache()
  async function reconcile({
    record,
    journal,
    assertCurrent,
    signal,
    logger
  }: StructuredAgentSessionGoneRun) {
    const { sessionId, location, accountHome, currentFence } = record
    const head = activeProviderContext(record).head?.handle
    if (
      record.provider !== 'pi' ||
      location.executionHostId !== LOCAL_EXECUTION_HOST_ID ||
      location.wslDistro !== null ||
      !isLegacyAgentSessionAccountHome(accountHome) ||
      head?.transport !== 'jsonl-rpc' ||
      head.agent !== 'pi' ||
      !isAbsolute(head.nativeId)
    ) {
      return
    }
    const cwd = record.launchDirectory?.trim()
      ? record.launchDirectory
      : splitWorktreeIdForFilesystem(location.workspaceId)?.worktreePath
    if (!cwd) {
      return
    }
    const sessionFile = head.nativeId
    const lineage = new Set(piConversationFiles(record.providerHandleChain))
    const cursor = journal.cursor()
    const identityKey = buildAtRestHistoryIdentityKey({
      sessionId,
      runtime: location.executionHostId,
      provider: record.provider,
      home: accountHome.path,
      head: JSON.stringify([sessionFile, head.resumeCursor, cwd]),
      incarnation: currentFence,
      epoch: cursor.epoch
    })
    const token = cache.begin(sessionId, identityKey)
    let proof: AtRestHistoryFileProof | undefined
    const isProofCurrent = async (statSignal = signal) => {
      const current = await cache.statAdmittedFile(sessionFile, statSignal, assertCurrent)
      return (
        token.isAlive() &&
        !!proof &&
        current.kind === 'found' &&
        isAtRestHistoryProofEqual(current.proof, proof)
      )
    }
    let verified = false
    try {
      const outcome = await runHistoryCatchUp({
        agentName: 'Pi',
        scope: 'pi-at-rest-history',
        sessionId,
        logger,
        signal,
        assertCurrent,
        timeoutMs: 10000,
        sink: createAtRestHistorySink(journal, currentFence, isProofCurrent),
        readView: (history, readSignal) => readPiHistoryJournalView(history, lineage, readSignal),
        prepare: async ({ view, history, signal: readSignal, check, yieldTurn }) => {
          const options = { signal: readSignal, assertCurrent }
          const boundary = String(cursor.sequence)
          const probe = await cache.probe({ sessionId, identityKey, boundary, ...options })
          if (probe.kind !== 'changed' && probe.kind !== 'miss') {
            return null
          }
          if (probe.kind === 'changed') {
            proof = probe.proof
          } else {
            const stat = await cache.statAdmittedFile(sessionFile, readSignal, assertCurrent)
            if (stat.kind !== 'found') {
              if (stat.kind === 'missing') {
                cache.recordMissing(token, options)
              }
              return null
            }
            proof = stat.proof
          }
          if (
            proof.size > PI_AT_REST_MAX_BYTES ||
            (probe.previousCleanProof &&
              isAtRestHistoryProofRegressed(probe.previousCleanProof, proof))
          ) {
            cache.recordDeclined(token, { ...options, proof, boundary })
            return null
          }
          const planned = await view()
          const historyBoundary = piHistoryBoundary(
            decodePiHistoryClaim(head.resumeCursor),
            planned
          )
          if (
            historyBoundary === undefined ||
            (await history.reads.runningTurn({ signal: readSignal }))
          ) {
            return null
          }
          check()
          const tree = await readPiTree(sessionFile, proof.size, cwd, check, yieldTurn)
          check()
          if (!tree) {
            return null
          }
          const branch = piBranchInTree(tree, historyBoundary.anchor, historyBoundary.claimed)
          if (!branch || branch === 'unknown-claim' || !completePiTail(branch.path)) {
            return null
          }
          const plan = await createPiHistoryImportPlan({
            sessionFile,
            epoch: planned.epoch,
            reads: history.reads,
            path: branch.path.filter((row) => !planned.accounted.has(row.id)),
            rewound: branch.rewound,
            divider: planned.hasRows,
            check,
            yieldTurn
          })
          // A no-op has no settlement to recheck the source before caching it.
          verified = plan !== null || (await isProofCurrent(readSignal))
          return plan
        }
      })
      if (verified && proof && outcome !== 'skipped') {
        cache.commitClean(token, {
          proof,
          boundary: String(outcome === 'nothing' ? cursor.sequence : journal.cursor().sequence),
          signal,
          assertCurrent
        })
      }
    } finally {
      token.finish()
    }
  }
  return { reconcile, forget: (sessionId: string) => cache.forget(sessionId) }
}
