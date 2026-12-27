import { useCallback, useId, useState } from 'react'
import { workflowAgentIdOfView } from '#shared/native-chat/transcript/subagents/native-chat-workflow-agent-view'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { chatPaneKey } from '#shared/agent-session/view/structured-agent-session-projection'
import { routeNativeChatHref } from '#shared/native-chat/file-access/native-chat-href-routing'
import type { CommentMarkdownLinkClickHandler } from '@/components/comment-markdown/comment-markdown-element-renderers'
import type { NativeChatSubagentView } from '@/lib/agent-session/navigation/native-chat-open-subagent'
import { useNativeChatHostOutage } from '../../native-chat/host-access/use-native-chat-host-outage'
import { NativeChatLinkProviders } from '../../native-chat/links/actions/NativeChatLinkProviders'
import {
  useNativeChatExplicitFileOpener,
  useNativeChatFileLinkClick
} from '../../native-chat/links/actions/use-native-chat-file-link-click'
import { NativeChatMessageList } from '../../native-chat/NativeChatMessageList'
import { useStructuredChatLiveSession } from '../../native-chat/session/structured/use-structured-chat-live-session'
import { NativeChatWorkflowAgentTranscript } from '../../native-chat/subagents/NativeChatWorkflowAgentTranscript'
import type { BotGroupSession } from './BotGroupSessionReader'
import { BotGroupTranscriptOwner, type useBotGroupFileContexts } from './BotGroupTranscriptOwner'
import type { BotGroupRoomLinks } from './use-bot-group-room-links'

type GroupFileContext =
  ReturnType<typeof useBotGroupFileContexts> extends Map<string, infer T> ? T : never

export default function BotGroupAgentTranscript({
  controller,
  sessionId,
  target,
  agentId,
  botId,
  tabId,
  files,
  roomLinks,
  onClose
}: {
  controller: BotGroupSession
  sessionId: string
  target: RuntimeClientTarget
  agentId: string
  botId?: string
  tabId: string
  files: GroupFileContext | null
  roomLinks: BotGroupRoomLinks
  onClose: () => void
}) {
  const [shown, setShown] = useState(agentId)
  const titleId = useId()
  const hostOutage = useNativeChatHostOutage(target)
  const session = useStructuredChatLiveSession(
    controller,
    controller.status === 'loading' ? 'reading' : 'known',
    sessionId,
    controller.agent,
    hostOutage === null
  )
  const openFileLink = useNativeChatFileLinkClick(
    files?.fileLinkContext ?? null,
    roomLinks.request,
    roomLinks.rootRef
  )
  const openFile = useNativeChatExplicitFileOpener(files?.fileLinkContext ?? null)
  // Resolve relative member file paths in the owning member's folder; web links use the room handler.
  const onLinkClick = useCallback<CommentMarkdownLinkClickHandler>(
    (event, href) =>
      (routeNativeChatHref(href).kind === 'file' ? openFileLink : roomLinks.onLinkClick)?.(
        event,
        href
      ),
    [openFileLink, roomLinks.onLinkClick]
  )
  const open = useCallback(
    (id: string | null) => (id === null ? onClose() : setShown(id)),
    [onClose]
  )
  const view: NativeChatSubagentView = {
    agentId: shown,
    open,
    sheet: {
      titleId,
      showWaiting: open
    }
  }
  const workflow = workflowAgentIdOfView(shown)
  const { children, finishedRuns } = controller.backgroundTasks
  return (
    <BotGroupTranscriptOwner context={files} sessionId={sessionId} tabId={tabId} isVisible>
      <NativeChatLinkProviders links={{ onLinkClick, openFile }}>
        <div
          data-group-bot={botId}
          className="@container/subagent-sheet flex h-[50vh] min-h-0 flex-col overflow-hidden rounded-md border border-border/60"
        >
          {workflow !== null ? (
            <NativeChatWorkflowAgentTranscript
              key={workflow}
              agentId={workflow}
              paneKey={chatPaneKey(sessionId)}
              source={{ sessionId, target, views: [...(children ?? []), ...(finishedRuns ?? [])] }}
              session={session}
              view={view}
              runtimeContext={files?.runtimeContext}
              isVisible
              expandSignal={false}
            />
          ) : (
            <NativeChatMessageList
              key={shown}
              session={session}
              journalItems={controller.journalItems}
              journalSubmissions={controller.submissions}
              subagentRoster={controller.subagentRoster}
              subagentView={view}
              runtimeContext={files?.runtimeContext}
              isVisible
              isWorking={false}
              expandSignal={false}
            />
          )}
        </div>
      </NativeChatLinkProviders>
    </BotGroupTranscriptOwner>
  )
}
