import { useContext, useEffect, useState, type Dispatch, type SetStateAction } from 'react'
import { NativeChatCodexWorkerScope } from './NativeChatCodexWorkerScope'
import { NativeChatToolRunWindowContext } from '../runs/native-chat-tool-run-window-context'
import type { NativeChatSubagentEntry } from '../../../../../../shared/native-chat/native-chat-types'
import { openOrchestrationDispatch } from '@/lib/agent-session/open/open-agent-message-sender'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { NativeChatCodexWorkerStart } from '../../conversation/slots/native-chat-codex-worker-slots'
import {
  NativeChatSubagentFacts,
  NativeChatSubagentRun
} from '../../subagents/NativeChatSubagentRun'
import { NativeChatSubagentSheetHost } from '../../subagents/NativeChatSubagentSheetLayer'
import { openNativeChatWorkerPreview } from '../../subagents/native-chat-open-subagent'
import { NativeChatVisualOwnerContext } from '../../media/visuals/native-chat-visual-owner'
import { NativeChatCodexWorkerInlineChildren } from './NativeChatCodexWorkerInlineChildren'
import { NativeChatMarkdown } from '../../markdown/NativeChatMarkdown'
import { structuredReadOwnerKey } from '../../session/structured/read/structured-agent-session-read-owner-registry'
import { NativeChatCodeBlock } from '../../markdown/code/NativeChatCodeBlock'
import {
  codexWorkerActivity,
  codexWorkerSubagentEntry,
  useCodexWorkerDispatchJournal,
  useCodexWorkerDispatchTokens,
  useCodexWorkerJournalTarget
} from './native-chat-codex-worker-journal'

function WorkerDetail({
  start,
  target
}: {
  start: NativeChatCodexWorkerStart
  target: RuntimeClientTarget
}): React.JSX.Element {
  const { worker, report } = start
  const host = useCodexWorkerJournalTarget(worker, target)
  const { isVisible } = useContext(NativeChatToolRunWindowContext)
  return (
    <NativeChatCodexWorkerScope
      sessionId={worker.chatSessionId!}
      worktreeId={worker.worktreeId}
      target={host}
      isVisible={isVisible}
    >
      {host ? (
        <WorkerJournalDetail start={start} target={host} isVisible={isVisible} />
      ) : (
        <WorkerDetailText report={report} entry={codexWorkerSubagentEntry(worker)} />
      )}
    </NativeChatCodexWorkerScope>
  )
}

function WorkerJournalDetail({
  start: { worker, report },
  target,
  isVisible
}: {
  start: NativeChatCodexWorkerStart
  target: RuntimeClientTarget
  isVisible: boolean
}): React.JSX.Element {
  const { rows, working, options, tokens } = useCodexWorkerDispatchJournal(
    worker.chatSessionId!,
    target,
    worker.dispatchId,
    isVisible
  )
  return (
    <WorkerDetailText
      report={report}
      activity={report ? undefined : codexWorkerActivity(rows, working)}
      entry={codexWorkerSubagentEntry(worker, options, tokens)}
    />
  )
}

function WorkerDetailText({
  activity,
  report,
  entry
}: {
  activity?: string
  report?: NativeChatCodexWorkerStart['report']
  entry: NativeChatSubagentEntry
}): React.JSX.Element {
  const content = report?.text ?? activity ?? entry.lastMessage
  return (
    <>
      {content ? (
        <NativeChatMarkdown
          data-native-chat-find-entry={report?.messageIds[0]}
          content={content}
          variant="document"
          renderCodeBlock={NativeChatCodeBlock}
          className="text-sm"
        />
      ) : null}
      <NativeChatSubagentFacts agent={entry} />
    </>
  )
}

type WorkerTokenReading = { sessionKey: string; tokens: number }
type WorkerTokenReadings = ReadonlyMap<string, WorkerTokenReading>

function WorkerTokenReader({
  worker,
  target,
  setReadings
}: {
  worker: NativeChatCodexWorkerStart['worker']
  target: RuntimeClientTarget
  setReadings: Dispatch<SetStateAction<WorkerTokenReadings>>
}): React.JSX.Element | null {
  const host = useCodexWorkerJournalTarget(worker, target)
  const { dispatchId, chatSessionId } = worker
  return chatSessionId && host ? (
    <WorkerTokenObservation
      dispatchId={dispatchId}
      sessionId={chatSessionId}
      target={host}
      setReadings={setReadings}
    />
  ) : null
}

function WorkerTokenObservation({
  dispatchId,
  sessionId,
  target,
  setReadings
}: {
  dispatchId: string
  sessionId: string
  target: RuntimeClientTarget
  setReadings: Dispatch<SetStateAction<WorkerTokenReadings>>
}): null {
  const { isVisible } = useContext(NativeChatToolRunWindowContext)
  const tokens = useCodexWorkerDispatchTokens(sessionId, target, dispatchId, isVisible)
  const sessionKey = structuredReadOwnerKey(sessionId, target)
  useEffect(() => {
    if (tokens === undefined) {
      return
    }
    const reading = { sessionKey, tokens }
    setReadings((current) => new Map(current).set(dispatchId, reading))
    return () =>
      setReadings((current) => {
        if (current.get(dispatchId) !== reading) {
          return current
        }
        const remaining = new Map(current)
        remaining.delete(dispatchId)
        return remaining
      })
  }, [dispatchId, sessionKey, setReadings, tokens])
  return null
}

function workerGroupEntries(
  starts: readonly NativeChatCodexWorkerStart[],
  readings: WorkerTokenReadings
): NativeChatSubagentEntry[] {
  const totals = new Map<string, { dispatchId: string; tokens: number }>()
  for (const {
    worker: { dispatchId }
  } of starts) {
    const reading = readings.get(dispatchId)
    // Follow-ups in the same chat report the same cumulative counter at a later point.
    if (reading && reading.tokens >= (totals.get(reading.sessionKey)?.tokens ?? 0)) {
      totals.set(reading.sessionKey, { dispatchId, tokens: reading.tokens })
    }
  }
  const byDispatch = new Map(
    Array.from(totals.values(), ({ dispatchId, tokens }) => [dispatchId, tokens])
  )
  return starts.map(({ worker }) =>
    codexWorkerSubagentEntry(worker, undefined, byDispatch.get(worker.dispatchId))
  )
}

export function NativeChatCodexWorkerRun({
  groupId,
  starts,
  target: suppliedTarget
}: {
  groupId: string
  starts: readonly NativeChatCodexWorkerStart[]
  target?: RuntimeClientTarget
}): React.JSX.Element | null {
  const host = useContext(NativeChatSubagentSheetHost)
  const owner = useContext(NativeChatVisualOwnerContext)
  const target = owner?.target ?? suppliedTarget
  const [readings, setReadings] = useState<WorkerTokenReadings>(() => new Map())
  return (
    <>
      {/* The group header needs usage while its roster is collapsed. */}
      {target && starts.length > 1
        ? starts.map(({ worker }) => (
            <WorkerTokenReader
              key={worker.dispatchId}
              worker={worker}
              target={target}
              setReadings={setReadings}
            />
          ))
        : null}
      <NativeChatSubagentRun
        disclosureId={groupId}
        block={{
          type: 'subagent-group',
          groupId,
          agents: workerGroupEntries(starts, readings)
        }}
        renderDetails={(id) => {
          const start = starts.find(({ worker }) => worker.dispatchId === id)
          if (start?.worker.chatSessionId && target) {
            return <WorkerDetail start={start} target={target} />
          }
          return start?.report ? (
            <p data-native-chat-find-entry={start.report.messageIds[0]}>{start.report.text}</p>
          ) : undefined
        }}
        renderChildren={(id) => {
          const start = starts.find(({ worker }) => worker.dispatchId === id)
          return host && target && start ? (
            <NativeChatCodexWorkerInlineChildren
              paneKey={host.paneKey}
              preview={{ ...start, target }}
            />
          ) : null
        }}
        onOpenSubagent={
          target
            ? (id) => {
                const start = starts.find(({ worker }) => worker.dispatchId === id)
                if (!start) {
                  return
                }
                if (host) {
                  openNativeChatWorkerPreview(host.paneKey, { ...start, target })
                } else {
                  void openOrchestrationDispatch(`dispatch:${id}`, start.worker.title, target)
                }
              }
            : undefined
        }
      />
    </>
  )
}
