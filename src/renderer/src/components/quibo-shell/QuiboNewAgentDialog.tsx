import type React from 'react'
import { useState } from 'react'
import { LazyBotCreationDialog } from '@/components/bots/lazy-bot-dialogs'

/** Orca's own dialog for a new bot, with its way over to Import. */
export function QuiboNewAgentDialog({ onClose }: { onClose: () => void }): React.JSX.Element {
  const [mode, setMode] = useState<'new' | 'import'>('new')
  return (
    <LazyBotCreationDialog
      mode={mode}
      onClose={onClose}
      onCreated={onClose}
      onImport={() => setMode('import')}
    />
  )
}
