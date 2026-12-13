import { useContext } from 'react'
import { NativeChatCodexWorkerScope } from './NativeChatCodexWorkerScope'
import { NativeChatToolRunWindowContext } from '../runs/native-chat-tool-run-window-context'
import type { NativeChatSubagentEntry } from '../../../../../../shared/native-chat/native-chat-types'
import { subagentEntryRunsOn } from '../../../../../../shared/native-chat/transcript/subagents/native-chat-subagent-entry-detail'
import { sayNativeChatSessionOptionTranslated as sayOption } from '../../session/options/controls/native-chat-session-option-labels-text'
import { openOrchestrationDispatch } from '@/lib/agent-session/open/open-agent-message-sender'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { NativeChatCodexWorkerStart } from '../../conversation/slots/native-chat-codex-worker-slots'
import { NativeChatSubagentRun } from '../../subagents/NativeChatSubagentRun'
import { NativeChatSubagentSheetHost } from '../../subagents/NativeChatSubagentSheetLayer'
import { openNativeChatWorkerPreview } from '../../subagents/native-chat-open-subagent'
import { NativeChatVisualOwnerContext } from '../../media/visuals/native-chat-visual-owner'
import { NativeChatCodexWorkerInlineChildren } from './NativeChatCodexWorkerInlineChildren'
import { NativeChatMarkdown } from '../../markdown/NativeChatMarkdown'
import { NativeChatCodeBlock } from '../../markdown/code/NativeChatCodeBlock'
import { describeLatestToolCall } from '../../../../../../shared/native-chat/tools/native-chat-tool-activity'
import {
  codexWorkerSubagentEntry,
  useCodexWorkerDispatchJournal,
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
  if (!worker.chatSessionId) {
    return <p>{report?.text}</p>
  }
  return (
    <NativeChatCodexWorkerScope
      sessionId={worker.chatSessionId}
      worktreeId={worker.worktreeId}
      target={host}
      isVisible={isVisible}
    >
      {host ? (
        <WorkerJournalDetail start={start} target={host} isVisible={isVisible} />
      ) : (
        <WorkerDetailText
          text={report?.text ?? codexWorkerSubagentEntry(worker).lastMessage ?? ''}
        />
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
  const { rows, working, options } = useCodexWorkerDispatchJournal(
    worker.chatSessionId!,
    target,
    worker.dispatchId,
    isVisible
  )
  const call = working
    ? rows
        .findLast((row) =>
          row.tools.some((tool) => tool.type === 'tool-call' && tool.state === 'running')
        )
        ?.tools.findLast((tool) => tool.type === 'tool-call' && tool.state === 'running')
    : undefined
  const operation = call?.type === 'tool-call' ? describeLatestToolCall(call) : ''
  const entry = codexWorkerSubagentEntry(worker, options)
  const text =
    report?.text ?? (operation || rows.findLast((row) => row.text)?.text || entry.lastMessage || '')
  return <WorkerDetailText text={text} entry={entry} />
}

function WorkerDetailText({
  text,
  entry
}: {
  text: string
  entry?: NativeChatSubagentEntry
}): React.JSX.Element {
  const model = entry ? subagentEntryRunsOn(entry, sayOption) : null
  return (
    <>
      {model ? <p className="text-xs text-chat-foreground-faint">{model}</p> : null}
      {text ? (
        <NativeChatMarkdown
          content={text}
          variant="document"
          renderCodeBlock={NativeChatCodeBlock}
          className="text-sm"
        />
      ) : null}
    </>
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
  return (
    <NativeChatSubagentRun
      disclosureId={groupId}
      block={{
        type: 'subagent-group',
        groupId,
        agents: starts.map(({ worker }) => codexWorkerSubagentEntry(worker))
      }}
      renderDetails={(id) => {
        const start = starts.find(({ worker }) => worker.dispatchId === id)
        if (start && target) {
          return <WorkerDetail start={start} target={target} />
        }
        return start?.report ? <p>{start.report.text}</p> : undefined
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
  )
}
