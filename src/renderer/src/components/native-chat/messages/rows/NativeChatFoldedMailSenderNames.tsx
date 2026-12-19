import { Fragment } from 'react'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { AgentMessageSender } from '../../../../../../shared/agent-session/journal/agent-session-message-source'
import { foldedMailSenderLabel } from '../../../../../../shared/agent-session/view/messages/folded-mail-card'
import { useAgentMessageSenderName } from '../agent-senders/native-chat-agent-message-sender-label'

/** Shown senders' live names, comma-joined; drawn and spoken alike so both follow a rename. */
export function FoldedMailSenderNames({
  senders,
  worktreeId,
  target,
  fallback
}: {
  senders: readonly AgentMessageSender[]
  worktreeId: string | null
  target?: RuntimeClientTarget
  fallback: string
}): React.JSX.Element {
  return (
    <>
      {senders.map((sender, index) => (
        <Fragment key={sender.party.address}>
          {index > 0 ? ', ' : null}
          <FoldedMailSenderText
            sender={sender}
            worktreeId={worktreeId}
            target={target}
            fallback={fallback}
          />
        </Fragment>
      ))}
    </>
  )
}

function FoldedMailSenderText({
  sender,
  worktreeId,
  target,
  fallback
}: {
  sender: AgentMessageSender
  worktreeId: string | null
  target?: RuntimeClientTarget
  fallback: string
}): React.JSX.Element {
  const resolved = useAgentMessageSenderName(sender, worktreeId, target)
  return <>{foldedMailSenderLabel(sender, resolved, fallback)}</>
}
