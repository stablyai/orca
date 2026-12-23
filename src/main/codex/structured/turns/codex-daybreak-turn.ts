import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import {
  agentSessionFailureFact,
  providerDiagnostic
} from '../../../../shared/agent-session/failures/agent-session-failure'
import { StructuredAgentSessionInputNotAdmitted } from '../../../native-chat/agent-session-wire/delivery/structured-agent-session-input-admission'
import { refuseLiveInput } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-dispatch-input'
import { codexCyberAccessProgram } from '../../../../shared/agent-session/options/codex-cyber-access-program'
import { listCodexModelPages } from '../catalog/codex-structured-model-catalog'
import type { CodexOpenedThread } from '../threads/codex-structured-thread-open'
import { codexStopTarget } from './codex-structured-turn-open-wait'
import type { CodexTurnHost } from './codex-structured-turn-contract'
import { codexDispatchRejection } from './codex-structured-turn-end-settlement'

/** Mirror admitted turns in Codex's thread list. Metadata never authorizes or retries a turn. */
export function codexDaybreakRecorder(
  connection: CodexTurnHost['connection'],
  opened: CodexOpenedThread
): ((enabled: boolean) => void) | undefined {
  const { threadId } = opened
  const saved = opened.thread?.daybreakEnabled
  if (opened.ephemeral || (saved !== null && typeof saved !== 'boolean')) {
    return undefined
  }

  // Leave ordinary threads unset. Serialize changes so a slow Blue write cannot undo Off.
  let last: boolean | undefined = saved === true
  let pending = Promise.resolve()
  return (enabled) => {
    pending = pending
      .then(async () => {
        if (enabled === last) {
          return
        }
        await connection.request(
          'thread/metadata/update',
          { threadId, daybreakEnabled: enabled },
          { timeoutMs: 3000 }
        )
        last = enabled
      })
      .catch(() => {
        // A timeout leaves the stored choice unknown. Reconcile on the next admitted turn.
        last = undefined
      })
  }
}

/** Neither steer nor a turn/start that may implicitly steer may change the running program. */
export function checkCodexTurnProgram(
  host: CodexTurnHost,
  turnId: string,
  requested: string | undefined
): void {
  const running = host.admittedProgram
  if (running?.turnId !== turnId || running.program !== codexCyberAccessProgram(requested)) {
    refuseLiveInput()
  }
}

function codexDaybreakModel(
  host: CodexTurnHost,
  choices: Readonly<Record<string, string>>
): string | undefined {
  return choices.model ?? host.appliedTurnOptions?.model ?? host.reportedOptions?.model
}

/** Picker caches guide display. Only the app server about to run this turn can confirm access. */
export async function verifyCodexDaybreakModel(
  host: CodexTurnHost,
  choices: Readonly<Record<string, string>>,
  signal?: AbortSignal
): Promise<string> {
  const model = codexDaybreakModel(host, choices)
  if (model) {
    const deadline = Date.now() + 5000
    const listing = await waitForPromiseWithSignal(
      listCodexModelPages((params) => {
        signal?.throwIfAborted()
        const timeoutMs = deadline - Date.now()
        if (timeoutMs <= 0) {
          throw new Error('Codex model listing timed out')
        }
        return host.connection.request('model/list', params, { timeoutMs })
      }).catch(() => null),
      signal
    )
    if (listing?.models.some((row) => row.id === model && row.supportsDaybreakBlue)) {
      return model
    }
    if (listing?.complete) {
      // A new chat may not have a bound catalog yet. Resolve its scope before refreshing.
      void host.catalogAccess?.demand?.({ relist: true }).catch(() => undefined)
    }
  }
  return rejectUnverifiedDaybreak()
}

/** The permission boundary may have yielded while the selected model changed. */
export function checkedDaybreakModel(
  host: CodexTurnHost,
  choices: Readonly<Record<string, string>>,
  verified: string | undefined
): string | undefined {
  const target = codexStopTarget(host)
  if (target) {
    const turnId = 'turnId' in target ? target.turnId : target.opening
    checkCodexTurnProgram(host, turnId, choices.cyberAccessProgram)
  }
  if (choices.cyberAccessProgram !== 'daybreakBlue') {
    return undefined
  }
  if (!verified || verified !== codexDaybreakModel(host, choices)) {
    rejectUnverifiedDaybreak()
  }
  return verified
}

function rejectUnverifiedDaybreak(): never {
  throw new StructuredAgentSessionInputNotAdmitted({
    state: 'rejected',
    ...codexDispatchRejection(
      agentSessionFailureFact('providerRejected', {
        detail: providerDiagnostic(
          'Could not verify Daybreak Blue for this model and account. Check the model picker or turn off Daybreak and try again.',
          'person'
        ),
        neverReachedAgent: true
      })
    )
  })
}
