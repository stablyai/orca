import { useCallback, useEffect, useEffectEvent, useState } from 'react'
import { useLatestHandler } from '@/lib/use-latest-handler'
import {
  PendingWorkspaceEmojiShortcodes,
  waitForWorkspaceEmojiShortcodes
} from '@/lib/workspace/display/pending-workspace-emoji-shortcodes'
import type { NewWorkspaceComposerCardProps } from './new-workspace-composer-card-props'

/** Holds a create while a picked setting saves or a typed shortcode waits for its dataset, then creates from the form as it is by then. */
export function useCreateAfterEmojiShortcodes(
  { name, onNameValueChange }: Pick<NewWorkspaceComposerCardProps, 'name' | 'onNameValueChange'>,
  createDisabled: boolean,
  createNow: () => Promise<void>,
  /** Whether the picks Create was pressed with get saved, else it stops; null when none is being saved. */
  settlePicks: (() => Promise<boolean> | null) | null,
  prefilled?: PendingWorkspaceEmojiShortcodes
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

  // Create from an effect: `createNow` reads the form from the render that follows the wait.
  const createWithSettledName = useEffectEvent(() => void createNow())
  useEffect(() => {
    if (phase === 'named') {
      setPhase('idle')
      createWithSettledName()
    }
  }, [phase])

  const handleCreate = useCallback((): void => {
    const saving = settlePicks?.()
    const loading = pendingEmojiShortcodes.isAwaited(name)
      ? waitForWorkspaceEmojiShortcodes()
      : undefined
    if (saving || loading) {
      setPhase('waiting')
      void (async () => {
        if ((await saving) === false) {
          setPhase('idle')
          return
        }
        await loading
        finishWaiting()
      })()
      return
    }
    void createNow()
  }, [createNow, finishWaiting, name, pendingEmojiShortcodes, settlePicks])

  const waiting = phase !== 'idle'
  return {
    createBlocked: createDisabled || waiting,
    waiting,
    handleCreate,
    pendingEmojiShortcodes
  }
}
