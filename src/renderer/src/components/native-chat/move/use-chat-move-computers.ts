import { useEffect, useRef, useState } from 'react'
import { askChatMove } from '@/runtime/native-chat/chat-move-runs'
import {
  EXECUTION_HOST_LABEL_FIELDS,
  selectExecutionHostDisplayLabel
} from '@/runtime/hosts/display/execution-host-display-label'
import { readComputerName } from '@/runtime/hosts/display/computer-name'
import { runtimeHostConnectionStateForEntry } from '@/runtime/hosts/connections/runtime-host-connection-state'
import { useRuntimeStatusByEnvironmentId } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useAppStore } from '@/store'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { useShallow } from '@/store/shallow'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { lastVerifiedRuntimeStatus } from '#shared/remote-runtime/host-status/runtime-host-status'
import type { ChatMoveCheckResult } from '#shared/rpc-contract/chat-move/chat-move-check'
import { createChatMoveChecks } from './chat-move-checks'
import { isMoveHost, type MovableChat } from './native-chat-move-context'
import type { ChatMoveReason } from './native-chat-move-words'

/** `reason`: why it can't take the chat; undefined once ready, null until it has answered. */
export type MoveComputer = {
  hostId: ExecutionHostId
  environmentId: string | null
  label: string
  reason: ChatMoveReason | null | undefined
}

// A computer that answers late must not hold up the others.
const REVEAL_MS = 3000

function installationIdOf(environmentId: string | null): string | null | undefined {
  const state = useAppStore.getState()
  return environmentId === null
    ? state.ownLineageInstallationId
    : lastVerifiedRuntimeStatus(state.runtimeStatusByEnvironmentId.get(environmentId))
        ?.hostDescriptor?.installationId
}

/** The computers a chat could go to, asked when the window opens. */
export function useChatMoveComputers({ sessionId, target }: MovableChat) {
  const from = target.kind === 'environment' ? target.environmentId : null
  const names = useAppStoreFields(
    [...EXECUTION_HOST_LABEL_FIELDS],
    useShallow((state) =>
      Object.fromEntries(
        state.runtimeEnvironments
          .filter((environment) => environment.id !== from && isMoveHost(environment))
          .map(({ id }) => [
            id,
            selectExecutionHostDisplayLabel(state, toRuntimeExecutionHostId(id))
          ])
      )
    )
  )
  const statuses = useRuntimeStatusByEnvironmentId()
  const [thisComputer, setThisComputer] = useState<string>()
  const [answers, setAnswers] = useState<ReadonlyMap<string, ChatMoveCheckResult>>(new Map())
  const [late, setLate] = useState(false)
  useEffect(() => {
    let current = true
    void readComputerName({ kind: 'local' }).then((name) => {
      if (current) {
        setThisComputer(name)
      }
    })
    const timer = setTimeout(() => setLate(true), REVEAL_MS)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [])

  // A chat on a server can only come here, so this computer asks for it.
  const asked = from === null ? Object.keys(names) : [from]
  // By computer: its name with the connection it has now, for those that can be asked.
  const reachable = new Map(
    asked.flatMap((id) => {
      const entry = statuses.get(id)
      const state = runtimeHostConnectionStateForEntry(entry)
      return state === 'connected' || state === 'workspace-window-closed'
        ? [[id, `${id} ${entry?.connectionGeneration ?? 0}:${entry?.hostContactEpoch ?? 0}`]]
        : []
    })
  )
  const checks = useRef<ReturnType<typeof createChatMoveChecks>>(null)
  useEffect(() => {
    const asking = createChatMoveChecks(
      (key, signal) =>
        askChatMove(
          'chatMove.check',
          { sessionId, from, to: from === null ? key.split(' ')[0] : null },
          signal
        ),
      setAnswers
    )
    checks.current = asking
    return () => asking.reach([])
  }, [from, sessionId])
  const askKeys = [...reachable.values()].join('\n')
  useEffect(
    () => checks.current?.reach(askKeys ? askKeys.split('\n') : []),
    [askKeys, from, sessionId]
  )

  // The answer doesn't say whose Git is too old, so the chat's own computer is asked alone.
  const [ownGitTooOld, setOwnGitTooOld] = useState(false)
  const someGitTooOld = [...answers.values()].some(
    (answer) => 'reason' in answer && answer.reason === 'git-too-old'
  )
  useEffect(() => {
    const installationId = installationIdOf(from)
    if (!someGitTooOld || !installationId) {
      return
    }
    const controller = new AbortController()
    void askChatMove<ChatMoveCheckResult>(
      'chatMove.check',
      { sessionId, installationId },
      controller.signal,
      target
    ).then((answer) => {
      if (!controller.signal.aborted) {
        setOwnGitTooOld('reason' in answer && answer.reason === 'git-too-old')
      }
    })
    return () => {
      controller.abort()
      setOwnGitTooOld(false)
    }
  }, [from, sessionId, someGitTooOld, target])

  const reasonOf = (id: string): MoveComputer['reason'] => {
    const key = reachable.get(id)
    if (key === undefined) {
      return 'offline'
    }
    const answer = answers.get(key)
    return answer ? ('reason' in answer ? answer.reason : undefined) : null
  }
  const others = Object.entries(names).map(([id, label]): MoveComputer => ({
    hostId: toRuntimeExecutionHostId(id),
    environmentId: id,
    label,
    reason: from === null ? reasonOf(id) : 'this-computer-first'
  }))
  const rows: MoveComputer[] =
    from === null
      ? others
      : [
          {
            hostId: LOCAL_EXECUTION_HOST_ID,
            environmentId: null,
            label: thisComputer ?? '',
            reason: thisComputer === undefined ? null : reasonOf(from)
          },
          ...others
        ]
  const ready = [...answers.values()].find((answer) => 'source' in answer)
  return {
    rows,
    /** Every row is known, or the wait has been long enough. */
    settled: late || rows.every((row) => row.reason !== null),
    facts: ready && 'source' in ready ? ready.source : undefined,
    ownGitTooOld,
    thisComputer: thisComputer ?? '',
    /** Asks this one computer again; the others keep their answers. */
    askAgain: (id: string | null) => {
      const host = id ?? from
      const retry = host === null ? undefined : reachable.get(host)
      if (!retry) {
        return
      }
      const keys = [...reachable.values()]
      checks.current?.reach(keys.filter((key) => key !== retry))
      checks.current?.reach(keys)
    }
  }
}
