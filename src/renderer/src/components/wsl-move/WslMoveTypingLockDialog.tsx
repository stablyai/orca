import React from 'react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate } from '@/i18n/use-translate'
import type { WslMoveTypingLockReason } from '../../../../shared/wsl-move/wsl-move-typing-lock'
import { useWslMoveTypingLock } from './wsl-move-typing-lock'

export function WslMoveTypingLockNotice({
  reason
}: {
  reason: WslMoveTypingLockReason | null
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Dialog open={reason !== null}>
      <DialogContent size="confirm" busy>
        <DialogHeader>
          <div className="flex items-center gap-2">
            <LoadingSpinner className="size-4" />
            <DialogTitle>
              {reason === 'give-back'
                ? t(
                    'wslMove.typingLock.giveBackTitle',
                    'Getting your projects ready to move again…'
                  )
                : t('wslMove.typingLock.title', 'Finishing the project move…')}
            </DialogTitle>
          </div>
          <DialogDescription>
            {t(
              'wslMove.typingLock.description',
              'Your unsaved text is kept. You can type again in a moment. Terminals and chats keep running.'
            )}
          </DialogDescription>
        </DialogHeader>
      </DialogContent>
    </Dialog>
  )
}

/** Not lazy: it must block input in the same step as the request that asks for it. */
export function WslMoveTypingLockDialog(): React.JSX.Element {
  return <WslMoveTypingLockNotice reason={useWslMoveTypingLock((state) => state.reason)} />
}
