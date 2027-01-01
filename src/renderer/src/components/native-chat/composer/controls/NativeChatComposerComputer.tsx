import { useAppStoreEntry } from '@/store/use-app-store-keys'
import { chatPaneKey } from '#shared/agent-session/view/structured-agent-session-projection'
import { Server } from 'lucide-react'
import { usePublishedMachineName } from '@/components/machine-identity/use-published-machine-name'
import { cn } from '@/lib/class-names'
import { parseExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import { NativeChatMoveButton, useMovableChat } from '../../move/NativeChatMoveButton'
import { FOOTER_TEXT } from './native-chat-composer-footer-text'

type ComputerProps = {
  hostId: ExecutionHostId
  name: string
  repoId: string | undefined
  canMove: boolean
  hiddenWhenNarrow: string
}

/** The computer a chat runs on: plain text, or a button while the chat can move to another one. */
export function NativeChatComposerComputer(props: ComputerProps): React.JSX.Element {
  return props.hostId === 'local' ? <ThisComputer {...props} /> : <Computer {...props} />
}

function ThisComputer(props: ComputerProps): React.JSX.Element {
  return <Computer {...props} name={usePublishedMachineName(props.name) ?? ''} />
}

function Computer({
  hostId,
  name,
  repoId,
  canMove,
  hiddenWhenNarrow
}: ComputerProps): React.JSX.Element {
  const chat = useMovableChat(canMove && parseExecutionHostId(hostId)?.kind !== 'ssh')
  const text = (
    <span className={FOOTER_TEXT} title={name || undefined}>
      {name}
    </span>
  )
  const label = (
    <span className={cn('min-w-0 max-w-40 shrink items-center gap-1', hiddenWhenNarrow)}>
      <Server className="size-3 shrink-0" aria-hidden />
      {text}
    </span>
  )
  return chat ? (
    <ChatMoveWorkerGuard sessionId={chat.sessionId} label={label}>
      <NativeChatMoveButton chat={chat} repoId={repoId} name={name}>
        {text}
      </NativeChatMoveButton>
    </ChatMoveWorkerGuard>
  ) : (
    label
  )
}

function ChatMoveWorkerGuard({
  sessionId,
  label,
  children
}: {
  sessionId: string
  label: React.JSX.Element
  children: React.JSX.Element
}): React.JSX.Element {
  const worker = useAppStoreEntry('runtimeAgentOrchestrationByPaneKey', chatPaneKey(sessionId))
  return worker ? label : children
}
