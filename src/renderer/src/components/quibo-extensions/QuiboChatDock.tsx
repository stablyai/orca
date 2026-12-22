import { useFactoryWorkerChatStore } from '@/lib/factory-workers/factory-worker-chat-store'
import { FactoryWorkerComposer } from '../native-chat/FactoryWorkerComposer'
import { NativeChatDock } from '../native-chat/pane/dock/NativeChatDock'

/** The chat dock, with a factory worker's own composer in place of the native contents. */
export function QuiboChatDock({
  ptyId,
  onSubmitted,
  children,
  ...dock
}: React.ComponentProps<typeof NativeChatDock> & {
  ptyId: string | null
  onSubmitted: () => void
}): React.JSX.Element {
  const isFactoryWorker = useFactoryWorkerChatStore((state) =>
    Boolean(ptyId && state.panesByPtyId[ptyId])
  )
  return (
    <NativeChatDock {...dock}>
      {ptyId && isFactoryWorker ? (
        // Cards, Stop and the native composer all type into the PTY, so none mount here.
        <FactoryWorkerComposer ptyId={ptyId} onSubmitted={onSubmitted} />
      ) : (
        children
      )}
    </NativeChatDock>
  )
}
