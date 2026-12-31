import { useEffect, useMemo, useState } from 'react'
import {
  agentSessionRefusedModelHiddenRows,
  createAgentSessionRefusedModelsReader
} from '#shared/agent-session/failures/agent-session-refused-models'
import {
  modelCliUpdateState,
  type OwnCliTooOld
} from '#shared/agent-session/failures/agent-session-model-failure-words'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'
import { rowsBesideStreamedText } from '#shared/agent-session/view/structured-agent-session-streamed-text-rows'
import { AGENT_CLI_UPDATE_CHAT_RUNTIME_CAPABILITY } from '#shared/agent-launch/installation/agent-cli-update'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import {
  lastVerifiedRuntimeStatus,
  type RuntimeEnvironmentStatus
} from '#shared/remote-runtime/host-status/runtime-host-status'
import { useAgentCliUpdate } from '@/components/agent-cli-update/use-agent-cli-update'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { appStoreActions } from '@/store/actions'
import { useNativeChatHostSetupView } from './native-chat-host-setup'
import { useRuntimeHostStatusViewSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'

// How long the host may take to carry the request on before the chat says to send a message.
const GOES_ON_WITHIN_MS = 4_000

const NO_IDS: ReadonlySet<string> = new Set()

const selectHostGoesOn = (entry: RuntimeEnvironmentStatus | undefined): boolean =>
  lastVerifiedRuntimeStatus(entry)?.capabilities?.includes(
    AGENT_CLI_UPDATE_CHAT_RUNTIME_CAPABILITY
  ) === true

/** What a chat shows of the Claude models its Claude Code refused, on a host that carries the request on. */
export type NativeChatRefusedModels = {
  /** The refusal still waiting: a failed turn's row, or a message Claude never got. */
  waiting: {
    rowId: string
    tooOld: OwnCliTooOld
    sessionId: string
    goesOn: 'turn' | 'unsent'
    shows: 'offer' | 'landing' | 'updated'
    /** Orca's request to go on is on its way, so the agent isn't waited on yet. */
    goingOn: boolean
    /** Null where a message continues the chat instead. */
    sendAgain: { run: () => void; busy: boolean } | null
  } | null
  /** Refused rows a later message or Orca passed, and reasons their message says. */
  hiddenRows: ReadonlySet<string>
  /** Refused turns that no longer say they failed. */
  quietTurns: ReadonlySet<string>
}

export function useNativeChatRefusedModels({
  target,
  sessionId,
  journalItems,
  submissions,
  backgroundWork,
  isWorking
}: {
  target: RuntimeClientTarget
  sessionId: string
  journalItems: readonly AgentJournalRenderItem[]
  submissions: readonly AgentJournalSubmission[]
  backgroundWork: boolean
  isWorking: boolean
}): NativeChatRefusedModels | null {
  const remoteGoesOn = useRuntimeHostStatusViewSelector(
    target.kind === 'environment' ? target.environmentId : null,
    selectHostGoesOn
  )
  const goesOn = target.kind === 'local' || remoteGoesOn
  const rows = rowsBesideStreamedText(journalItems)
  const [readRefused] = useState(createAgentSessionRefusedModelsReader)
  const refused = useMemo(
    () => (goesOn ? readRefused(rows, submissions) : null),
    [goesOn, readRefused, rows, submissions]
  )
  const waiting = refused?.waiting?.tooOld.agent === 'claude' ? refused.waiting : null
  const rowId = waiting?.rowId ?? null
  const view = useAgentCliUpdate(target, waiting ? 'claude' : undefined)
  const updated = waiting !== null && modelCliUpdateState(waiting.tooOld, view).updated
  // The refusal this chat saw waiting on an older version; one opened after its update has none.
  const [sawOlder, setSawOlder] = useState<string | null>(null)
  const [resending, setResending] = useState<string | null>(null)
  if (waiting && !updated && view.installedVersion && sawOlder !== rowId) {
    setSawOlder(rowId)
  } else if (sawOlder && updated && backgroundWork) {
    setSawOlder(null)
  }
  const goingOn = waiting?.goingOn === true
  const settling = updated && sawOlder === rowId
  const landing = goingOn || settling
  const resendingThis = resending !== null && resending === rowId
  useEffect(() => {
    if (settling) {
      const timer = setTimeout(() => setSawOlder(null), GOES_ON_WITHIN_MS)
      return () => clearTimeout(timer)
    }
    return undefined
  }, [settling])

  const retryMessageId = waiting?.clientMessageId
  // Beside a working agent, Send again would read as if the message already went.
  const sendsAgain = retryMessageId !== undefined && !backgroundWork && !isWorking
  return useMemo(() => {
    if (!refused) {
      return null
    }
    const passed = refused.passed.filter(({ tooOld }) => tooOld.agent === 'claude')
    const quiet = updated && !landing ? [...passed, waiting] : passed
    const sendAgain = (messageId: string): void => {
      setResending(rowId)
      void callRuntimeRpc(
        target,
        'agentCliUpdate.run',
        { agent: 'claude', sessionId, retryMessageId: messageId },
        { timeoutMs: 30_000 }
      )
        .then(({ ok }) => ok)
        .catch(() => false)
        .then((sent) => {
          if (!sent) {
            void appStoreActions.checkAgentCliUpdatesOnOpen(target, { agents: ['claude'] })
          }
          setTimeout(() => setResending(null), sent ? GOES_ON_WITHIN_MS : 0)
        })
    }
    return {
      waiting: waiting && {
        rowId: waiting.rowId,
        tooOld: waiting.tooOld,
        sessionId,
        goesOn: retryMessageId ? 'unsent' : 'turn',
        goingOn,
        shows: landing ? 'landing' : updated ? 'updated' : 'offer',
        sendAgain:
          retryMessageId && sendsAgain
            ? { run: () => sendAgain(retryMessageId), busy: resendingThis }
            : null
      },
      hiddenRows: idsOf(agentSessionRefusedModelHiddenRows({ waiting, passed })),
      quietTurns: idsOf(quiet.flatMap((one) => (one?.turnItemId ? [one.turnItemId] : [])))
    }
  }, [
    refused,
    waiting,
    rowId,
    retryMessageId,
    updated,
    landing,
    goingOn,
    sendsAgain,
    resendingThis,
    target,
    sessionId
  ])
}

/** The agent hasn't got Orca's request to go on yet, so its Update card stands: the line that says it
 *  was asked and the wait for its reply come together. */
export function useNativeChatBeforeUpdateRequest(
  subagentId: string | null,
  stopping: boolean
): boolean {
  const waiting = useNativeChatHostSetupView()?.refusedModels?.waiting
  return waiting?.goingOn === true && subagentId === null && !stopping
}

function idsOf(ids: readonly string[]): ReadonlySet<string> {
  return ids.length > 0 ? new Set(ids) : NO_IDS
}
