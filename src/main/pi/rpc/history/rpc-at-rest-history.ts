import { isAbsolute } from 'node:path'
import { splitWorktreeIdForFilesystem } from '../../../../shared/worktree/id'
import { isLegacyAgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { sessionIdFromFileName } from '../../../ai-vault/parsing/session-scanner-accumulator'
import { supportsSupervisedProviderChildLocation } from '../../../provider-process/supervised-provider-child-location'
import { createAtRestHistorySink } from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-at-rest-history-sink'
import { runHistoryCatchUp } from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up'
import type { StructuredAgentSessionGoneRun } from '../../../native-chat/agent-session-wire/host/structured-agent-session-conversation-open'
import {
  buildAtRestHistoryIdentityKey,
  createAtRestHistorySourceCache,
  isAtRestHistoryProofEqual,
  isAtRestHistoryProofRegressed
} from '../../../native-chat/agent-session-wire/host/structured-agent-session-at-rest-history-source'
import { readPiSessionHeader, samePiDirectory } from '../launch/pi-session-header'
import { completedPiHistory, createPiHistoryImportPlan } from './rpc-history-import'
import {
  decodePiHistoryClaim,
  canContinuePiImport,
  type PiHistoryJournalView,
  piHistoryAnchor,
  readPiHistoryJournalView
} from './rpc-history-journal-view'
import { readPiSessionBranch } from './rpc-session-file-tail'
import type { PiRpcFamilyAgent } from '../pi-rpc-family'

export function createPiAtRestHistory(agent: PiRpcFamilyAgent = 'pi') {
  const cache = createAtRestHistorySourceCache()
  return {
    clear: cache.clear,
    forget: cache.forget,
    async reconcile(chat: StructuredAgentSessionGoneRun) {
      const { record, journal, signal, assertCurrent, logger } = chat
      const head = record.providerHandleChain.at(-1)?.handle
      const cwd = record.launchDirectory?.trim()
        ? record.launchDirectory
        : splitWorktreeIdForFilesystem(record.location.workspaceId)?.worktreePath
      if (
        record.provider !== agent ||
        head?.agent !== agent ||
        head.transport !== 'jsonl-rpc' ||
        record.providerHandleChain.findLast((link) => link.origin !== 'resumed')?.origin !==
          'adopted' ||
        !supportsSupervisedProviderChildLocation(record.location) ||
        !isLegacyAgentSessionAccountHome(record.accountHome) ||
        !cwd ||
        !isAbsolute(head.nativeId)
      ) {
        return
      }
      const { sessionId, currentFence } = record
      const sessionFile = head.nativeId
      const cursor = journal.cursor()
      const identityKey = buildAtRestHistoryIdentityKey({
        sessionId,
        runtime: record.location.executionHostId,
        provider: agent,
        home: record.accountHome.path,
        head: JSON.stringify([sessionFile, cwd, head.resumeCursor]),
        incarnation: currentFence,
        epoch: cursor.epoch
      })
      const token = cache.begin(sessionId, identityKey)
      const checkCurrent = () => {
        assertCurrent?.()
        if (!token.isAlive()) {
          throw new Error('session-history-obsolete')
        }
      }
      try {
        const probe = await cache.probe({
          sessionId,
          identityKey,
          boundary: String(cursor.sequence),
          signal,
          assertCurrent: checkCurrent
        })
        if (probe.kind !== 'changed' && probe.kind !== 'miss') {
          return
        }
        const source =
          probe.kind === 'changed'
            ? { kind: 'found' as const, proof: probe.proof }
            : await cache.statAdmittedFile(sessionFile, signal, checkCurrent)
        if (source.kind === 'missing') {
          cache.recordMissing(token, { signal, assertCurrent: checkCurrent })
          return
        }
        if (
          source.kind !== 'found' ||
          (probe.previousCleanProof &&
            isAtRestHistoryProofRegressed(probe.previousCleanProof, source.proof))
        ) {
          return
        }
        const { proof } = source
        const unchanged = async () => {
          const latest = await cache.statAdmittedFile(sessionFile, signal, checkCurrent)
          return latest.kind === 'found' && isAtRestHistoryProofEqual(proof, latest.proof)
        }
        let complete = false
        const outcome = await runHistoryCatchUp<PiHistoryJournalView>({
          agentName: 'Pi',
          scope: 'pi-at-rest-history',
          sessionId,
          sink: createAtRestHistorySink(chat, unchanged),
          signal,
          assertCurrent: checkCurrent,
          logger,
          timeoutMs: 10_000,
          canContinue: canContinuePiImport,
          readView: (history, signal) =>
            readPiHistoryJournalView(history, new Set([sessionFile]), signal, agent),
          prepare: async ({ view, history, check, yieldTurn, signal }) => {
            complete = false
            const header = await readPiSessionHeader(sessionFile).catch(() => null)
            if (
              !header ||
              header.id !== sessionIdFromFileName(sessionFile) ||
              !(await samePiDirectory(header.cwd, cwd))
            ) {
              return null
            }
            const start = await view()
            const claim = decodePiHistoryClaim(head.resumeCursor)
            const anchor = piHistoryAnchor(claim, start)
            if (!anchor) {
              return null
            }
            const branch = await readPiSessionBranch(
              sessionFile,
              anchor,
              signal,
              yieldTurn,
              claim?.entry
            )
            if (!branch) {
              return null
            }
            const path = completedPiHistory(branch.path)
            complete = path.length === branch.path.length
            return createPiHistoryImportPlan({
              sessionFile,
              agent,
              epoch: history.cursor().epoch,
              reads: history.reads,
              path: path.filter((entry) => !start.accounted.has(entry.id)),
              rewound: branch.rewound,
              divider: start.hasRows,
              check,
              yieldTurn
            })
          }
        })
        if (outcome !== 'skipped' && (await unchanged())) {
          if (outcome === 'nothing' && cursor.sequence !== journal.cursor().sequence) {
            return
          }
          const remember = complete ? cache.commitClean : cache.recordDeclined
          remember(token, {
            proof,
            boundary: String(journal.cursor().sequence),
            signal,
            assertCurrent: checkCurrent
          })
        }
      } finally {
        token.finish()
      }
    }
  }
}
