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
import {
  codexWorkerActivity,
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
  const { rows, working, options } = useCodexWorkerDispatchJournal(
    worker.chatSessionId!,
    target,
    worker.dispatchId,
    isVisible
  )
  return (
    <WorkerDetailText
      report={report}
      activity={report ? undefined : codexWorkerActivity(rows, working)}
      entry={codexWorkerSubagentEntry(worker, options)}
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
  const model = subagentEntryRunsOn(entry, sayOption)
  return (
    <>
      {model ? <p className="text-xs text-chat-foreground-faint">{model}</p> : null}
      {content ? (
        <NativeChatMarkdown
          data-native-chat-find-entry={report?.messageIds[0]}
          content={content}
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
  )
}
