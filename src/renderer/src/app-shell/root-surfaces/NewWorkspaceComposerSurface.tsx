import { Suspense, useState } from 'react'
import { typingFocusTarget } from '@/components/languages/focus-return'
import { NewWorkspaceComposerModal } from '@/components/new-workspace/composer/new-workspace-composer-modal-preload'
import { NewWorkspaceComposerLoading } from './NewWorkspaceComposerLoading'

export function NewWorkspaceComposerSurface(): React.JSX.Element {
  // Captured above Suspense: on a cold load the loading dialog takes focus before the composer mounts.
  const [opener] = useState(typingFocusTarget)
  return (
    <Suspense fallback={<NewWorkspaceComposerLoading opener={opener} />}>
      <NewWorkspaceComposerModal opener={opener} />
    </Suspense>
  )
}
