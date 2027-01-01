import { useCallback, useEffect, useEffectEvent, useState } from 'react'
import { useLatestHandler } from '@/lib/use-latest-handler'
import {
  PendingWorkspaceEmojiShortcodes,
  waitForWorkspaceEmojiShortcodes
} from '@/lib/workspace/display/pending-workspace-emoji-shortcodes'
import type { NewWorkspaceComposerCardProps } from './new-workspace-composer-card-props'

/** Holds a create while a typed shortcode waits for its dataset, then creates with the emoji name. */
export function useCreateAfterEmojiShortcodes(
  { name, onNameValueChange }: Pick<NewWorkspaceComposerCardProps, 'name' | 'onNameValueChange'>,
  createDisabled: boolean,
  createNow: () => Promise<void>,
  prefilled?: PendingWorkspaceEmojiShortcodes,
  taskUnchanged?: () => boolean
): {
  createBlocked: boolean
  /** A create was asked for and has not started yet. */
  waiting: boolean
  handleCreate: () => void
  pendingEmojiShortcodes: PendingWorkspaceEmojiShortcodes
} {
  const [pendingEmojiShortcodes] = useState(
    () => prefilled ?? new PendingWorkspaceEmojiShortcodes()
  )
  const [phase, setPhase] = useState<'idle' | 'waiting' | 'named'>('idle')

  const finishWaiting = useLatestHandler(() => {
    const completed = pendingEmojiShortcodes.complete(name)
    if (completed) {
      onNameValueChange(completed.value)
    }
    setPhase('named')
  })

  // Create from an effect: `createNow` reads the name from the render that follows onNameValueChange.
  const createWithSettledName = useEffectEvent(() => {
    if (!createDisabled && (taskUnchanged?.() ?? true)) {
      void createNow()
    }
  })
  useEffect(() => {
    if (phase === 'named') {
      setPhase('idle')
      createWithSettledName()
    }
  }, [phase])

  const handleCreate = useCallback((): void => {
    if (pendingEmojiShortcodes.isAwaited(name)) {
      setPhase('waiting')
      void waitForWorkspaceEmojiShortcodes().then(finishWaiting)
      return
    }
    void createNow()
  }, [createNow, finishWaiting, name, pendingEmojiShortcodes])

  const waiting = phase !== 'idle'
  return {
    createBlocked: createDisabled || waiting,
    waiting,
    handleCreate,
    pendingEmojiShortcodes
  }
}
