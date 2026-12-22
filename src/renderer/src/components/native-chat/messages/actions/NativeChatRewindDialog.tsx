import { useEffect, useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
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
import { cn } from '@/lib/class-names'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { AgentSessionRewindCheckpointAvailability } from '../../../../../../shared/agent-session/lifecycle/rewind/agent-session-rewind'
import type { AgentSessionRewindConfirmAnswer } from '../../../../../../shared/agent-session/lifecycle/rewind/agent-session-rewind-request'
import { useNativeChatSlackMirrorContext } from '../../slack-mirror/native-chat-slack-mirror'
import { sayNativeChatRewindCheckpointUnavailable } from './native-chat-rewind-copy'
import {
  nativeChatRewindRestoresFilesStart,
  rememberNativeChatRewindRestoresFiles
} from './native-chat-rewind-files-choice'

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
  const [prompt, setPrompt] = useState<PendingRewindPrompt | null>(null)

  useEffect(() => controller.subscribe(setPrompt), [controller])

  if (!prompt) {
    return null
  }

  return <NativeChatRewindDialog key={prompt.id} prompt={prompt} controller={controller} />
}

function NativeChatRewindDialog({
  prompt,
  controller
}: {
  prompt: PendingRewindPrompt
  controller: NativeChatRewindDialogController
}): React.JSX.Element {
  const t = useTranslate()
  const checkboxId = useId()
  const slackPosted = useNativeChatSlackMirrorContext()?.anyPosted === true
  const [availability, setAvailability] = useState<CheckpointCheckState>('checking')
  const rememberedRestoreFiles = useAppStoreKey(
    'settings',
    (settings) => settings?.nativeChatRewindRestoresFiles ?? true
  )
  const [restoreFiles, setRestoreFiles] = useState(() =>
    nativeChatRewindRestoresFilesStart(rememberedRestoreFiles)
  )

  useEffect(() => {
    const abortController = new AbortController()
    void prompt
      .checkCheckpoint(prompt.itemId, abortController.signal)
      .then((result) => {
        if (!abortController.signal.aborted) {
          setAvailability(result)
        }
      })
      .catch(() => {
        if (!abortController.signal.aborted) {
          setAvailability({ canRestoreFiles: false, reason: 'checkpoint-unavailable' })
        }
      })
    return () => {
      abortController.abort()
    }
  }, [prompt])

  const isChecking = availability === 'checking'
  const canRestoreFiles = !isChecking && availability.canRestoreFiles
  const willRestoreFiles = canRestoreFiles && restoreFiles
  const toggleNote = isChecking
    ? t('components.native-chat.rewind.checkingSnapshot', 'Checking file snapshot...')
    : canRestoreFiles
      ? t(
          'components.native-chat.rewind.restoreFilesDescription',
          'Undoes both agent and manual file edits made since this turn.'
        )
      : sayNativeChatRewindCheckpointUnavailable(availability.reason)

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
            {t(
              'components.native-chat.rewind.confirmationBase',
              'Discard this message and everything after it. The message returns to the composer so you can edit and resend it.'
            )}
          </DialogDescription>
        </DialogHeader>
        <label
          htmlFor={checkboxId}
          className={cn(
            'flex items-start gap-3 rounded-lg border border-border/70 px-3 py-2.5 transition-colors',
            canRestoreFiles
              ? 'cursor-pointer bg-muted/20 hover:bg-accent/40'
              : 'cursor-not-allowed opacity-60'
          )}
        >
          <Checkbox
            id={checkboxId}
            checked={willRestoreFiles}
            disabled={!canRestoreFiles}
            onCheckedChange={(checked) => setRestoreFiles(checked === true)}
            className="mt-0.5"
          />
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-medium text-foreground">
              {t('components.native-chat.rewind.restoreFilesLabel', 'Also rewind workspace files')}
            </span>
            <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">
              {toggleNote}
            </span>
          </span>
        </label>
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
            variant={willRestoreFiles ? 'destructive' : 'default'}
            disabled={isChecking}
            onClick={() => {
              // Remember only a choice the user could make; a disabled checkbox says nothing.
              if (canRestoreFiles) {
                rememberNativeChatRewindRestoresFiles(restoreFiles)
              }
              controller.settle(prompt.id, { confirmed: true, restoreFiles: willRestoreFiles })
            }}
          >
            {willRestoreFiles
              ? t('components.native-chat.rewind.confirmWithFiles', 'Rewind chat & files')
              : t('components.native-chat.rewind.confirm', 'Rewind')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
