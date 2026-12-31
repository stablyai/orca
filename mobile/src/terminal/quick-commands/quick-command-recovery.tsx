import {
  createContext,
  useRef,
  useState,
  useContext,
  useLayoutEffect,
  type ReactNode,
  type RefObject
} from 'react'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { QuickCommandDraft } from './quick-command-draft'

type EditorDraft = QuickCommandDraft & { initial: QuickCommandDraft }

export type QuickCommandSession = {
  visible: boolean
  clientId: string | null
  worktreeId: string
  setVisible: (visible: boolean) => void
  client: RpcClient | null
}

type SheetView = 'list' | 'editor' | 'agent' | 'delete'

type Recovery = {
  client: RpcClient
  clientId: string | null
  worktreeId: string
  draft: EditorDraft
  sentId: string | null
}

const QuickCommandRecoveryContext = createContext<RefObject<Recovery | null> | null>(null)

// The route can temporarily unmount the session while verifying a relayed workspace.
export function QuickCommandRecovery({ children }: { children: ReactNode }) {
  const slot = useRef<Recovery | null>(null)
  return (
    <QuickCommandRecoveryContext.Provider value={slot}>
      {children}
    </QuickCommandRecoveryContext.Provider>
  )
}

export function useQuickCommandEditor({
  client,
  clientId,
  worktreeId,
  visible,
  setVisible
}: QuickCommandSession) {
  const [view, setView] = useState<SheetView>('list')
  const [draft, setDraft] = useState<EditorDraft | null>(null)
  const sentCommandIdRef = useRef<string | null>(null)
  const recovery = useContext(QuickCommandRecoveryContext)
  const mounted = useRef(false)
  const restoring = useRef(false)
  useLayoutEffect(() => {
    if (!recovery) {
      return
    }
    if (!mounted.current) {
      mounted.current = true
      const saved = recovery.current
      if (
        saved &&
        saved.client === client &&
        saved.clientId === clientId &&
        saved.worktreeId === worktreeId
      ) {
        restoring.current = !visible
        setDraft(saved.draft)
        setView('editor')
        sentCommandIdRef.current = saved.sentId
        setVisible(true)
      }
    }
    return () => {
      recovery.current =
        client && visible && draft
          ? { client, clientId, worktreeId, draft, sentId: sentCommandIdRef.current }
          : null
    }
  }, [recovery, client, clientId, worktreeId, draft, visible, setVisible])

  return { view, setView, draft, setDraft, sentCommandIdRef, restoring }
}
