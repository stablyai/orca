import { useFactoryWorkerChatStore } from '@/lib/factory-workers/factory-worker-chat-store'
import {
  NativeChatSessionGate,
  type NativeChatSessionGateProps
} from '../native-chat/host-access/NativeChatSessionGate'

/** Core vouches for a factory worker's session, so the hook-status gate (which a herdr pane never passes) is skipped. */
export function QuiboChatSessionGate(props: NativeChatSessionGateProps): React.JSX.Element {
  const { children, paneKey, ptyId } = props
  const worker = useFactoryWorkerChatStore((state) =>
    ptyId ? state.panesByPtyId[ptyId] : undefined
  )
  if (!worker) {
    return <NativeChatSessionGate {...props} />
  }
  return (
    <>
      {children({
        paneKey,
        agent: worker.agent,
        sessionId: worker.sessionId,
        transcriptPath: null,
        ptyId
      })}
    </>
  )
}
