import type { KeyboardEvent, ReactNode } from 'react'
import { MessageCircle } from 'lucide-react'
import { WorkerActivityDetails } from '@/components/bots/work/WorkerActivityRow'
import { chatWorkerGroup, chatWorkerGroupLabel } from '@/components/bots/work/chat-worker-groups'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card'
import { useTranslate } from '@/i18n/use-translate'
import { sessionWorkerNeverStarted } from '#shared/orchestration-session-workers'
import { useNativeChatWorkers } from '../native-chat-workers-context'
import { useOpenChatWorker } from '../workers/use-open-chat-worker'

/** A worker's name in its coordinator's message; hover says how it stands now, a click opens it. */
export function NativeChatWorkerLink({
  dispatchId,
  children
}: {
  dispatchId: string
  children: ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const openWorker = useOpenChatWorker()
  const worker = useNativeChatWorkers().find((each) => each.dispatchId === dispatchId)
  if (!worker || !openWorker || sessionWorkerNeverStarted(worker)) {
    return <>{children}</>
  }
  const open = (): void => openWorker(worker)
  return (
    <HoverCard openDelay={400} closeDelay={100}>
      <HoverCardTrigger asChild>
        <a
          role="link"
          tabIndex={0}
          className="cursor-pointer underline"
          onClick={open}
          onKeyDown={(event: KeyboardEvent) => {
            if (event.key === 'Enter') {
              open()
            }
          }}
        >
          <MessageCircle className="me-1 inline size-3.5 align-[-0.125em]" aria-hidden />
          {children}
        </a>
      </HoverCardTrigger>
      <HoverCardContent variant="workspace-details">
        <WorkerActivityDetails
          title={worker.title}
          status={chatWorkerGroupLabel(chatWorkerGroup(worker), t)}
          agent={worker.agent ?? undefined}
          progressNote={worker.progressNote ?? undefined}
          summary={worker.summary ?? undefined}
          workspaceId={worker.worktreeId}
        />
      </HoverCardContent>
    </HoverCard>
  )
}
