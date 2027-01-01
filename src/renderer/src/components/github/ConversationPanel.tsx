import React from 'react'
import { TabsContent } from '@/components/ui/tabs'
import { GitHubImageUploadPendingContext } from './use-github-image-uploads'

export function ConversationPanel({ children }: React.PropsWithChildren): React.JSX.Element {
  // A description, comment and replies can each have an independent upload queue.
  const pendingEditors = React.useRef(new Set<AbortSignal>())
  const [hasPendingUpload, setHasPendingUpload] = React.useState(false)
  const reportPending = React.useCallback((source: AbortSignal, pending: boolean) => {
    if (pending) {
      pendingEditors.current.add(source)
    } else if (!pendingEditors.current.delete(source)) {
      return
    }
    setHasPendingUpload(pendingEditors.current.size > 0)
  }, [])

  return (
    <TabsContent
      value="conversation"
      forceMount={hasPendingUpload || undefined}
      className="mt-0 data-[state=inactive]:hidden"
    >
      <GitHubImageUploadPendingContext.Provider value={reportPending}>
        {children}
      </GitHubImageUploadPendingContext.Provider>
    </TabsContent>
  )
}
