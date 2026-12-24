import { useCallback, useEffect, useEffectEvent, useState } from 'react'
import { useLatestHandler } from '@/lib/use-latest-handler'
import {
  completeWorkspaceEmojiShortcodesTypedBeforeLoad,
  isAwaitingWorkspaceEmojiShortcodes,
  waitForWorkspaceEmojiShortcodes
} from '@/lib/workspace/display/workspace-emoji-shortcodes'
import type { NewWorkspaceComposerCardProps } from './new-workspace-composer-card-props'

/** Holds a create while a typed shortcode waits for its dataset, then creates with the emoji name. */
export function useCreateAfterEmojiShortcodes(
  { name, onNameValueChange }: Pick<NewWorkspaceComposerCardProps, 'name' | 'onNameValueChange'>,
  createDisabled: boolean,
  createNow: () => Promise<void>
): { createBlocked: boolean; handleCreate: () => void } {
  const [phase, setPhase] = useState<'idle' | 'waiting' | 'named'>('idle')

  const finishWaiting = useLatestHandler(() => {
    const completed = completeWorkspaceEmojiShortcodesTypedBeforeLoad(name)
    if (completed) {
      onNameValueChange(completed.value)
    }
    setPhase('named')
  })

  // Create from an effect: `createNow` reads the name from the render that follows onNameValueChange.
  const createWithSettledName = useEffectEvent(() => void createNow())
  useEffect(() => {
    if (phase === 'named') {
      setPhase('idle')
      createWithSettledName()
    }
  }, [phase])

  const handleCreate = useCallback((): void => {
    if (isAwaitingWorkspaceEmojiShortcodes(name)) {
      setPhase('waiting')
      void waitForWorkspaceEmojiShortcodes().then(finishWaiting)
      return
    }
    void createNow()
  }, [createNow, finishWaiting, name])

  return { createBlocked: createDisabled || phase !== 'idle', handleCreate }
}
