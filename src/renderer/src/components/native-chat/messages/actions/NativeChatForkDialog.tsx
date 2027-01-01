import { useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DialogCancel, DialogWarning } from '@/components/ui/dialog-parts'
import { useTranslate } from '@/i18n/use-translate'
import {
  INITIAL_FORK_DIALOG_STATE,
  beginForkCancel,
  finishForkDialog,
  formatForkHistorySize,
  isLargeForkHistory,
  openForkConfirmation,
  resolveForkSourceSize,
  startForkCopy,
  type NativeChatForkDialogState
} from './native-chat-fork-dialog-state'

export type NativeChatForkDialogActions = {
  readSourceSize: (signal: AbortSignal) => Promise<number | null>
  onConfirm: () => void
  onCancelCopy: () => void
  onDismiss: () => void
}

type DialogSnapshot = {
  id: number
  state: NativeChatForkDialogState
}

export type NativeChatForkDialogController = {
  hasHost: () => boolean
  isOpen: () => boolean
  openConfirmation: (itemId: string, actions: NativeChatForkDialogActions) => boolean
  confirm: () => void
  dismiss: () => void
  cancelCopy: () => void
  finish: () => void
  subscribe: (listener: (snapshot: DialogSnapshot) => void) => () => void
}

/** Isolated controller so opening, sizing, or cancelling the fork dialog never re-renders the transcript. */
export function createNativeChatForkDialogController(): NativeChatForkDialogController {
  let nextId = 1
  let snapshot: DialogSnapshot = { id: 0, state: INITIAL_FORK_DIALOG_STATE }
  let activeActions: NativeChatForkDialogActions | null = null
  let sizeAbort: AbortController | null = null
  const listeners = new Set<(next: DialogSnapshot) => void>()

  const emit = () => {
    for (const listener of listeners) {
      listener(snapshot)
    }
  }

  const abortSizeLookup = () => {
    sizeAbort?.abort()
    sizeAbort = null
  }

  return {
    hasHost: () => listeners.size > 0,
    isOpen: () => snapshot.state.phase !== 'idle',
    openConfirmation: (itemId, actions) => {
      const next = openForkConfirmation(snapshot.state, itemId)
      if (next === snapshot.state) {
        return false
      }
      abortSizeLookup()
      const dialogId = nextId++
      activeActions = actions
      snapshot = { id: dialogId, state: next }
      emit()
      const lookupAbort = new AbortController()
      sizeAbort = lookupAbort
      void actions
        .readSourceSize(lookupAbort.signal)
        .then((byteSize) => {
          if (lookupAbort.signal.aborted || snapshot.id !== dialogId) {
            return
          }
          snapshot = {
            id: dialogId,
            state: resolveForkSourceSize(snapshot.state, itemId, byteSize)
          }
          emit()
        })
        .catch(() => {
          if (lookupAbort.signal.aborted || snapshot.id !== dialogId) {
            return
          }
          snapshot = { id: dialogId, state: resolveForkSourceSize(snapshot.state, itemId, null) }
          emit()
        })
      return true
    },
    confirm: () => {
      if (snapshot.state.phase !== 'confirming') {
        return
      }
      abortSizeLookup()
      snapshot = { id: snapshot.id, state: startForkCopy(snapshot.state) }
      emit()
      activeActions?.onConfirm()
    },
    dismiss: () => {
      if (snapshot.state.phase !== 'confirming') {
        return
      }
      abortSizeLookup()
      const actions = activeActions
      activeActions = null
      snapshot = { id: snapshot.id, state: finishForkDialog() }
      emit()
      actions?.onDismiss()
    },
    cancelCopy: () => {
      if (snapshot.state.phase !== 'copying' || snapshot.state.cancelling) {
        return
      }
      snapshot = { id: snapshot.id, state: beginForkCancel(snapshot.state) }
      emit()
      activeActions?.onCancelCopy()
    },
    finish: () => {
      abortSizeLookup()
      activeActions = null
      if (snapshot.state.phase === 'idle') {
        return
      }
      snapshot = { id: snapshot.id, state: finishForkDialog() }
      emit()
    },
    subscribe: (listener) => {
      listeners.add(listener)
      listener(snapshot)
      return () => {
        listeners.delete(listener)
        if (listeners.size === 0 && snapshot.state.phase === 'confirming') {
          abortSizeLookup()
          const actions = activeActions
          activeActions = null
          snapshot = { id: snapshot.id, state: finishForkDialog() }
          actions?.onDismiss()
        }
      }
    }
  }
}

export function NativeChatForkDialogHost({
  controller
}: {
  controller: NativeChatForkDialogController
}): React.JSX.Element | null {
  const [snapshot, setSnapshot] = useState<DialogSnapshot>({
    id: 0,
    state: INITIAL_FORK_DIALOG_STATE
  })

  useEffect(() => controller.subscribe(setSnapshot), [controller])

  if (snapshot.state.phase === 'idle') {
    return null
  }

  return <NativeChatForkDialog key={snapshot.id} state={snapshot.state} controller={controller} />
}

function NativeChatForkDialog({
  state,
  controller
}: {
  state: Exclude<NativeChatForkDialogState, { phase: 'idle' }>
  controller: NativeChatForkDialogController
}): React.JSX.Element {
  const t = useTranslate()
  const formattedSize = formatForkHistorySize(state.byteSize)
  const isLarge = isLargeForkHistory(state.byteSize)

  if (state.phase === 'copying') {
    return (
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) {
            controller.cancelCopy()
          }
        }}
      >
        <DialogContent
          size="confirm"
          onPointerDownOutside={(event) => event.preventDefault()}
          onInteractOutside={(event) => event.preventDefault()}
        >
          <DialogHeader>
            <DialogTitle>
              {t('components.native-chat.fork.copyingTitle', 'Forking chat…')}
            </DialogTitle>
            <DialogDescription>
              {formattedSize
                ? t(
                    'components.native-chat.fork.copyingDescriptionWithSize',
                    'Copying {{size}} of conversation history into a new chat tab.',
                    { size: formattedSize }
                  )
                : t(
                    'components.native-chat.fork.copyingDescription',
                    'Copying conversation history into a new chat tab.'
                  )}
            </DialogDescription>
          </DialogHeader>
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none" />
            <span>
              {state.cancelling
                ? t('components.native-chat.fork.cancellingStatus', 'Cancelling copy…')
                : t('components.native-chat.fork.copyingStatus', 'Copying conversation history…')}
            </span>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={state.cancelling}
              onClick={() => controller.cancelCopy()}
            >
              {t('components.native-chat.fork.cancel', 'Cancel')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    )
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          controller.dismiss()
        }
      }}
    >
      <DialogContent size="confirm" initialFocus="cancel">
        <DialogHeader>
          <DialogTitle>
            {t('components.native-chat.fork.confirmTitle', 'Fork this chat?')}
          </DialogTitle>
          <DialogDescription>
            {t(
              'components.native-chat.fork.confirmDescription',
              'Copies conversation history up to this response into a new chat tab. No tokens are spent until you send a message.'
            )}
          </DialogDescription>
        </DialogHeader>
        {formattedSize ? (
          isLarge ? (
            <DialogWarning>
              {t(
                'components.native-chat.fork.confirmLargeSize',
                "This chat's history is {{size}} and may take a moment to copy.",
                { size: formattedSize }
              )}
            </DialogWarning>
          ) : (
            <p className="text-xs leading-relaxed text-muted-foreground">
              {t('components.native-chat.fork.confirmSize', 'Chat history size: {{size}}.', {
                size: formattedSize
              })}
            </p>
          )
        ) : null}
        <DialogFooter>
          <DialogCancel onClick={() => controller.dismiss()}>
            {t('components.native-chat.fork.cancel', 'Cancel')}
          </DialogCancel>
          <Button type="button" size="sm" onClick={() => controller.confirm()}>
            {t('components.native-chat.fork.confirmAction', 'Fork chat')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
