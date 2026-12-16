import { NativeChatCodexWorkerIcon } from './NativeChatCodexWorkerIcon'
import type { ReactNode } from 'react'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { NativeChatSubagentHead } from '../../subagents/NativeChatSubagentHead'
import { NativeChatSubagentRun } from '../../subagents/NativeChatSubagentRun'
import type { nativeChatSubagentHeads } from '../../subagents/native-chat-subagent-scope'
import { NativeChatCodexDispatchChildRow } from './NativeChatCodexDispatchChildRow'
import type { codexDispatchChildren } from './native-chat-codex-dispatch-children'
import type { codexWorkerTranscriptRows } from './native-chat-codex-worker-journal'

type Row = ReturnType<typeof codexWorkerTranscriptRows>[number]

export function NativeChatCodexWorkerChildRows({
  rows,
  heads,
  dispatches,
  target,
  isVisible,
  openChild,
  renderActivity
}: {
  rows: readonly Row[]
  heads: ReturnType<typeof nativeChatSubagentHeads>
  dispatches: ReturnType<typeof codexDispatchChildren> | null
  target: RuntimeClientTarget
  isVisible: boolean
  openChild: (agentId: string) => void
  renderActivity?: (row: Row) => ReactNode
}): React.JSX.Element {
  return (
    <>
      {rows.map((row) => {
        const { id, groups } = row
        const child = dispatches?.get(id)
        if (child) {
          return (
            <NativeChatCodexDispatchChildRow
              key={id}
              rowId={id}
              preview={child}
              target={target}
              isVisible={isVisible}
            />
          )
        }
        if (!renderActivity && groups.length === 0) {
          return null
        }
        return (
          <div key={id} data-native-chat-row={id}>
            {renderActivity?.(row)}
            {groups.map((block) => (
              <NativeChatSubagentRun
                icon={<NativeChatCodexWorkerIcon />}
                key={block.groupId}
                block={block}
                disclosureId={id}
                onOpenSubagent={openChild}
              />
            ))}
          </div>
        )
      })}
      {heads.map(({ agentId, entry }) => (
        <NativeChatSubagentHead
          key={agentId}
          agentId={agentId}
          icon={<NativeChatCodexWorkerIcon />}
          entry={entry}
          onOpen={openChild}
        />
      ))}
    </>
  )
}
