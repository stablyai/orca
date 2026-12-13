import { useContext, useMemo } from 'react'
import type { AgentSessionExecutionOptions } from '../../../../../../shared/agent-session/options/protocol/agent-session-execution-options'
import { useTranslate } from '@/i18n/use-translate'
import { openOrchestrationDispatch } from '@/lib/agent-session/open/open-agent-message-sender'
import { NativeChatEventOpenButton } from '../../messages/events/NativeChatEventOpenButton'
import { useNativeChatWorkers } from '../../native-chat-workers-context'
import {
  openNativeChatWorkerPreview,
  type NativeChatWorkerPreview
} from '../../subagents/native-chat-open-subagent'
import { NativeChatSubagentSheetHeader } from '../../subagents/NativeChatSubagentSheetHeader'
import { NativeChatSubagentSheetHost } from '../../subagents/NativeChatSubagentSheetLayer'
import { codexWorkerSubagentEntry } from './native-chat-codex-worker-journal'
import {
  codexWorkerChildPath,
  type codexWorkerSubagentTranscript
} from './native-chat-codex-worker-subagents'

const NO_SUBAGENT_ROWS = new Map()

export function NativeChatCodexWorkerSheetHeader({
  preview,
  titleId,
  onClose,
  stop,
  transcript,
  options,
  tokens
}: {
  preview: NativeChatWorkerPreview
  titleId: string
  onClose: () => void
  stop?: React.ReactNode
  transcript?: ReturnType<typeof codexWorkerSubagentTranscript>
  options?: AgentSessionExecutionOptions
  tokens?: number
}): React.JSX.Element {
  const t = useTranslate()
  const host = useContext(NativeChatSubagentSheetHost)
  const workers = useNativeChatWorkers()
  const { worker } = preview
  const { entries, parents, ancestors } = useMemo(() => {
    const ancestors: NativeChatWorkerPreview[] = []
    const byId = new Map<string, ReturnType<typeof codexWorkerSubagentEntry>>()
    const parentById = new Map(transcript?.parents)
    for (let child = preview; child.parent; child = child.parent) {
      ancestors.unshift(child.parent)
      byId.set(child.parent.worker.dispatchId, codexWorkerSubagentEntry(child.parent.worker))
      parentById.set(child.worker.dispatchId, child.parent.worker.dispatchId)
    }
    for (const entry of workers) {
      if (
        entry.agent === 'codex' ||
        (!entry.agent && entry.chatSessionId === worker.chatSessionId)
      ) {
        byId.set(entry.dispatchId, codexWorkerSubagentEntry(entry))
      }
    }
    byId.set(worker.dispatchId, codexWorkerSubagentEntry(worker, options, tokens))
    for (const [id, entry] of transcript?.entries ?? []) {
      byId.set(id, entry)
    }
    return { entries: byId, parents: parentById, ancestors }
  }, [worker, workers, transcript, preview, options, tokens])
  function select(id: string | null): void {
    if (id === null) {
      onClose()
      return
    }
    if (host && (id === worker.dispatchId || transcript?.parents.has(id))) {
      const childPath = transcript
        ? codexWorkerChildPath(id, worker.dispatchId, transcript.parents)
        : []
      openNativeChatWorkerPreview(host.paneKey, { ...preview, childPath })
      return
    }
    const ancestor = ancestors.find((entry) => entry.worker.dispatchId === id)
    if (host && ancestor) {
      openNativeChatWorkerPreview(host.paneKey, ancestor)
      return
    }
    const next = workers.find((entry) => entry.dispatchId === id)
    if (host && next) {
      openNativeChatWorkerPreview(host.paneKey, {
        worker: next,
        target: preview.target,
        prompt: ''
      })
    }
  }
  return (
    <NativeChatSubagentSheetHeader
      chain={[
        ...ancestors.map((ancestor) => ancestor.worker.dispatchId),
        worker.dispatchId,
        ...(preview.childPath ?? [])
      ]}
      entries={entries}
      subagentRows={transcript?.subagentRows ?? NO_SUBAGENT_ROWS}
      parents={parents}
      onOpen={select}
      controls={{
        titleId,
        stop,
        showWaiting: select,
        waiting: worker.pendingQuestion ? worker.dispatchId : undefined
      }}
      actions={
        <NativeChatEventOpenButton
          name={t('components.native-chat.visualOpenInNewTab', 'Open in new tab')}
          onOpen={() => {
            void openOrchestrationDispatch(
              `dispatch:${worker.dispatchId}`,
              worker.title,
              preview.target
            )
          }}
        />
      }
    />
  )
}
