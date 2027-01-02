import { Suspense, useState } from 'react'
import { ModalBoundary } from '@/app-shell/root-surfaces/app-root-surface-boundaries'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useUnsentFolderPrompts } from '@/lib/workspace/creation/folder/unsent-folder-prompts'

function createDialog() {
  // Reloading the window would erase the unsent prompts.
  return lazyWithRetry(() => import('./UnsentFolderPromptDialog'), {
    reloadKey: 'unsent-folder-prompt',
    canRecover: () => false
  })
}

function LoadUnsentFolderPromptDialog({ prompt }: { prompt: string }): React.JSX.Element {
  // Boundary Retry remounts this loader, so React.lazy does not replay its cached rejection.
  const [Dialog] = useState(createDialog)
  return (
    <Suspense fallback={null}>
      <Dialog prompt={prompt} />
    </Suspense>
  )
}

export function UnsentFolderPromptDialogHost(): React.JSX.Element | null {
  const prompt = useUnsentFolderPrompts((state) => (state.minimized ? undefined : state.prompts[0]))
  return prompt ? (
    <ModalBoundary boundaryId="modal.unsent-folder-prompt">
      <LoadUnsentFolderPromptDialog prompt={prompt} />
    </ModalBoundary>
  ) : null
}
