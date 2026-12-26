import { join } from 'node:path'
import { activeProviderContext } from '#shared/agent-session/conversation-context/agent-session-provider-context'
import { isLegacyAgentSessionAccountHome } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { isNativeLocalLocation } from '#shared/execution-host/execution-host'
import { createAtRestHistorySink } from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-at-rest-history-sink'
import type { StructuredAgentSessionGoneRun } from '../../../native-chat/agent-session-wire/host/structured-agent-session-conversation-open'
import {
  buildAtRestHistoryIdentityKey,
  createAtRestHistorySourceCache,
  isAtRestHistoryProofEqual
} from '../../../native-chat/agent-session-wire/host/structured-agent-session-at-rest-history-source'
import { findCodexThreadRollout } from '../../history/rollouts/codex-store-rollout'
import {
  canonicalCodexGoneRunThreadId,
  localCodexGoneRunPath
} from '../threads/codex-gone-run-rollout'
import { catchUpCodexThread } from '../threads/codex-structured-thread-catch-up'
import {
  runCodexProviderAppServer,
  type CodexProviderInvocationDeps
} from './codex-provider-session-rename'

const TIMEOUT_MS = 15_000

export function createCodexAtRestHistory(invocation: CodexProviderInvocationDeps) {
  const cache = createAtRestHistorySourceCache()
  return {
    forget: cache.forget,
    async reconcile(chat: StructuredAgentSessionGoneRun) {
      const { record, journal, logger } = chat
      const head = activeProviderContext(record).head
      const threadId = canonicalCodexGoneRunThreadId(head?.handle.nativeId)
      const home = isLegacyAgentSessionAccountHome(record.accountHome)
        ? localCodexGoneRunPath(record.accountHome.path)
        : undefined
      if (
        record.provider !== 'codex' ||
        head?.handle.agent !== 'codex' ||
        head.handle.transport !== 'codex-app-server' ||
        !isNativeLocalLocation(record.location) ||
        !home ||
        !threadId
      ) {
        return
      }
      const { sessionId } = record
      const cursor = journal.cursor()
      const identityKey = buildAtRestHistoryIdentityKey({
        sessionId,
        runtime: record.location.executionHostId,
        provider: record.provider,
        home,
        head: JSON.stringify([head.linkId, threadId]),
        incarnation: record.currentFence,
        epoch: cursor.epoch
      })
      const timeout = AbortSignal.timeout(TIMEOUT_MS)
      const signal = chat.signal ? AbortSignal.any([chat.signal, timeout]) : timeout
      const token = cache.begin(sessionId, identityKey)
      const assertCurrent = () => {
        signal.throwIfAborted()
        chat.assertCurrent?.()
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
          assertCurrent
        })
        if (probe.kind !== 'changed' && probe.kind !== 'miss') {
          return
        }
        const path =
          probe.kind === 'changed'
            ? probe.proof.transcriptPath
            : await findCodexThreadRollout(join(home, 'sessions'), threadId, {
                launchEnv: (await invocation.resolveEnvironment?.()) ?? process.env,
                strictErrors: true,
                assertCurrent
              })
        if (!path) {
          cache.recordMissing(token, { signal, assertCurrent })
          return
        }
        const source =
          probe.kind === 'changed'
            ? { kind: 'found' as const, proof: probe.proof }
            : await cache.statAdmittedFile(path, signal, assertCurrent)
        if (source.kind !== 'found' || !source.proof.size) {
          return
        }
        const { proof } = source
        const unchanged = async () => {
          const latest = await cache.statAdmittedFile(path, signal, assertCurrent)
          return latest.kind === 'found' && isAtRestHistoryProofEqual(proof, latest.proof)
        }
        const pending = await journal.reads.input({ kind: 'unsettled-submissions' })
        assertCurrent()
        if (pending.submissions.length) {
          return
        }
        const complete = await runCodexProviderAppServer(
          record,
          {
            ...invocation,
            resolveLaunchArgs: () => record.launchArgs ?? invocation.resolveLaunchArgs()
          },
          { timeoutMs: TIMEOUT_MS, experimentalApi: true, passive: true, signal },
          (rpc) =>
            catchUpCodexThread({
              connection: rpc,
              threadId,
              singleBatch: true,
              sessionId,
              sink: createAtRestHistorySink(chat, unchanged),
              signal: rpc.signal,
              assertCurrent,
              liveTurns: true,
              timeoutMs: TIMEOUT_MS,
              logger
            })
        )
        if (complete && (await unchanged())) {
          cache.commitClean(token, {
            proof,
            boundary: String(journal.cursor().sequence),
            signal,
            assertCurrent
          })
        }
      } finally {
        token.finish()
      }
    }
  }
}
