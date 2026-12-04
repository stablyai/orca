import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DialogCancel } from '@/components/ui/dialog-parts'
import { useTranslate } from '@/i18n/use-translate'
import type { AgentSessionRewindCheckpointAvailability } from '../../../../../../shared/agent-session/lifecycle/rewind/agent-session-rewind'
import type { AgentSessionRewindConfirmAnswer } from '../../../../../../shared/agent-session/lifecycle/rewind/agent-session-rewind-request'
import { useNativeChatSlackMirrorContext } from '../../slack-mirror/native-chat-slack-mirror'
import { sayNativeChatRewindCheckpointUnavailable } from './native-chat-rewind-copy'

type PendingRewindPrompt = {
  id: number
  itemId: string
  checkCheckpoint: (
    itemId: string,
    signal?: AbortSignal
  ) => Promise<AgentSessionRewindCheckpointAvailability>
  resolve: (answer: AgentSessionRewindConfirmAnswer) => void
}

export type NativeChatRewindDialogController = {
  hasHost: () => boolean
  open: (
    itemId: string,
    checkCheckpoint: (
      itemId: string,
      signal?: AbortSignal
    ) => Promise<AgentSessionRewindCheckpointAvailability>
  ) => Promise<AgentSessionRewindConfirmAnswer>
  subscribe: (listener: (prompt: PendingRewindPrompt | null) => void) => () => void
  settle: (promptId: number, answer: AgentSessionRewindConfirmAnswer) => void
}

/** Isolated controller so opening or closing the rewind dialog never re-renders the transcript. */
export function createNativeChatRewindDialogController(): NativeChatRewindDialogController {
  let nextId = 1
  let current: PendingRewindPrompt | null = null
  const listeners = new Set<(prompt: PendingRewindPrompt | null) => void>()
  const emit = () => {
    for (const listener of listeners) {
      listener(current)
    }
  }
  return {
    hasHost: () => listeners.size > 0,
    open: (itemId, checkCheckpoint) =>
      new Promise<AgentSessionRewindConfirmAnswer>((resolve) => {
        if (current) {
          current.resolve({ confirmed: false })
        }
        current = { id: nextId++, itemId, checkCheckpoint, resolve }
        emit()
      }),
    subscribe: (listener) => {
      listeners.add(listener)
      listener(current)
      return () => {
        listeners.delete(listener)
        if (listeners.size === 0 && current) {
          const abandoned = current
          current = null
          abandoned.resolve({ confirmed: false })
        }
      }
    },
    settle: (promptId, answer) => {
      if (!current || current.id !== promptId) {
        return
      }
      const settled = current
      current = null
      emit()
      settled.resolve(answer)
    }
  }
}

type CheckpointCheckState = 'checking' | AgentSessionRewindCheckpointAvailability

export function NativeChatRewindDialogHost({
  controller
}: {
  controller: NativeChatRewindDialogController
}): React.JSX.Element | null {
  const t = useTranslate()
  const slackPosted = useNativeChatSlackMirrorContext()?.anyPosted === true
  const [prompt, setPrompt] = useState<PendingRewindPrompt | null>(null)
  const [availability, setAvailability] = useState<CheckpointCheckState>('checking')

  useEffect(() => controller.subscribe(setPrompt), [controller])

  useEffect(() => {
    if (!prompt) {
      return
    }
    const controller = new AbortController()
    setAvailability('checking')
    void prompt
      .checkCheckpoint(prompt.itemId, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) {
          setAvailability(result)
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setAvailability({ canRestoreFiles: false, reason: 'checkpoint-unavailable' })
        }
      })
    return () => {
      controller.abort()
    }
  }, [prompt])

  if (!prompt) {
    return null
  }

  const canRestoreFiles = availability !== 'checking' && availability.canRestoreFiles
  const unavailableNote =
    availability !== 'checking' && !availability.canRestoreFiles
      ? sayNativeChatRewindCheckpointUnavailable(availability.reason)
      : null

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          controller.settle(prompt.id, { confirmed: false })
        }
      }}
    >
      <DialogContent size="confirm" initialFocus="cancel">
        <DialogHeader>
          <DialogTitle>{t('components.native-chat.rewind.title', 'Rewind to here?')}</DialogTitle>
          <DialogDescription>
            {canRestoreFiles
              ? t(
                  'components.native-chat.rewind.confirmationWithFiles',
                  'Discard this message and everything after it? The message returns to the composer so you can edit and resend it. "Rewind files too" also undoes your own file edits made since then.'
                )
              : t(
                  'components.native-chat.rewind.confirmationBase',
                  'Discard this message and everything after it? The message returns to the composer so you can edit and resend it.'
                )}
          </DialogDescription>
        </DialogHeader>
        {unavailableNote ? (
          <p className="text-xs leading-relaxed text-muted-foreground">{unavailableNote}</p>
        ) : null}
        {slackPosted ? (
          <p className="text-xs leading-relaxed text-muted-foreground">
            {t(
              'components.native-chat.slackMirror.rewindStays',
              'Messages already in Slack stay there.'
            )}
          </p>
        ) : null}
        <DialogFooter>
          <DialogCancel onClick={() => controller.settle(prompt.id, { confirmed: false })}>
            {t('components.native-chat.rewind.cancel', 'Cancel')}
          </DialogCancel>
          <Button
            type="button"
            size="sm"
            variant="destructive"
            disabled={!canRestoreFiles}
            onClick={() => controller.settle(prompt.id, { confirmed: true, restoreFiles: true })}
          >
            {t('components.native-chat.rewind.confirmWithFiles', 'Rewind files too')}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="default"
            onClick={() => controller.settle(prompt.id, { confirmed: true, restoreFiles: false })}
          >
            {t('components.native-chat.rewind.confirmChatOnly', 'Rewind chat only')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
