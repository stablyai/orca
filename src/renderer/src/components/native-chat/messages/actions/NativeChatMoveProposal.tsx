import { useContext, useState } from 'react'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import { AiVaultSessionMoveDialog } from '@/components/right-sidebar/ai-vault/session-list/AiVaultSessionMoveDialog'
import { useNativeChatMoveOffer } from '@/components/tab-bar/session-actions/native-chat-move-offer'
import { useNativeChatMoveSourceDistro } from '@/components/tab-bar/session-actions/native-chat-move-source-distro'
import {
  NativeChatViewTabContext,
  type NativeChatViewTab
} from '../../pane/ownership/native-chat-view-memory'

type Proposal = { session: string; workspace: string }

export default function NativeChatMoveProposal({
  proposal
}: {
  proposal: Proposal
}): React.JSX.Element | null {
  const view = useContext(NativeChatViewTabContext)
  return view && view.worktreeId !== proposal.workspace ? (
    <MoveOffer key={view.conversation} view={view} proposal={proposal} />
  ) : null
}

function MoveOffer({
  view,
  proposal
}: {
  view: NativeChatViewTab
  proposal: Proposal
}): React.JSX.Element | null {
  const [open, setOpen] = useState(true)
  const tabs = useAppStoreEntry('unifiedTabsByWorktree', view.worktreeId)
  const tab = tabs?.find((item) => item.id === view.tabId)
  const chat =
    tab?.contentType === 'agent-session' && tab.entityId === proposal.session
      ? { sessionId: tab.entityId, agent: tab.agentSessionAgent }
      : undefined
  const offer = useNativeChatMoveOffer(view.worktreeId, view.tabId, chat, open && !!chat)
  const distro = useNativeChatMoveSourceDistro(offer ? view.worktreeId : null)
  if (!open || !chat || !offer || distro === undefined) {
    return null
  }
  return (
    <AiVaultSessionMoveDialog
      closeOpen
      proposedWorkspaceId={proposal.workspace}
      session={{
        agent: offer.agent,
        executionHostId: offer.hostId,
        accountWslDistro: distro,
        ...(offer.pairingRevision !== undefined
          ? { hostPairingRevision: offer.pairingRevision }
          : {})
      }}
      sessionId={chat.sessionId}
      currentWorkspaceId={view.worktreeId}
      open={open}
      onOpenChange={setOpen}
    />
  )
}
