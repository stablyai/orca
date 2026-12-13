import { NativeChatCodexWorkerIcon } from './NativeChatCodexWorkerIcon'
import { useContext } from 'react'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { NativeChatCodexWorkerScope } from './NativeChatCodexWorkerScope'
import {
  openNativeChatWorkerPreview,
  type NativeChatWorkerPreview
} from '../../subagents/native-chat-open-subagent'
import { NativeChatSubagentRun } from '../../subagents/NativeChatSubagentRun'
import { NativeChatSubagentSheetHost } from '../../subagents/NativeChatSubagentSheetLayer'
import {
  codexWorkerOperation,
  codexWorkerSubagentEntry,
  useCodexWorkerDispatchJournal
} from './native-chat-codex-worker-journal'
import { codexDispatchChildActivity } from './native-chat-codex-dispatch-children'

export function NativeChatCodexDispatchChildRow({
  rowId,
  preview,
  target,
  isVisible
}: {
  rowId: string
  preview: NativeChatWorkerPreview
  target: RuntimeClientTarget
  isVisible: boolean
}): React.JSX.Element {
  const host = useContext(NativeChatSubagentSheetHost)
  const { worker } = preview
  const journal = useCodexWorkerDispatchJournal(
    worker.chatSessionId!,
    target,
    worker.dispatchId,
    isVisible
  )
  const current = codexDispatchChildActivity(worker, journal)
  return (
    <div data-native-chat-row={rowId}>
      <NativeChatCodexWorkerScope
        sessionId={worker.chatSessionId!}
        worktreeId={worker.worktreeId}
        target={target}
        isVisible={isVisible}
      >
        <NativeChatSubagentRun
          icon={<NativeChatCodexWorkerIcon />}
          disclosureId={rowId}
          block={{
            type: 'subagent-group',
            groupId: rowId,
            agents: [
              {
                ...codexWorkerSubagentEntry(current, journal.options, journal.tokens),
                operation: journal.working ? codexWorkerOperation(journal.rows) : undefined
              }
            ]
          }}
          onOpenSubagent={
            host
              ? () => openNativeChatWorkerPreview(host.paneKey, { ...preview, worker: current })
              : undefined
          }
        />
      </NativeChatCodexWorkerScope>
    </div>
  )
}
