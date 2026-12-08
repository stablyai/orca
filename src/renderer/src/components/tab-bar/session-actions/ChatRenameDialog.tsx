import { useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DialogCancel } from '@/components/ui/dialog-parts'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { submitChatRename, type ChatRenameTarget } from './chat-rename-target'

export function ChatRenameDialog({
  target,
  onClose
}: {
  target: ChatRenameTarget
  onClose: () => void
}) {
  const t = useTranslate()
  const inputRef = useRef<HTMLInputElement>(null)
  const [name, setName] = useState(target.initialName)
  const label = t('components.tab.bar.chatRename.label', 'Rename chat')
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          onClose()
        }
      }}
    >
      <DialogContent
        size="form"
        aria-describedby={undefined}
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          inputRef.current?.focus()
          inputRef.current?.select()
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          if (target.returnFocus instanceof HTMLElement && target.returnFocus.isConnected) {
            target.returnFocus.focus({ preventScroll: true })
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>{label}</DialogTitle>
        </DialogHeader>
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault()
            submitChatRename(target, name)
            onClose()
          }}
        >
          <Input
            ref={inputRef}
            aria-label={label}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
          <DialogFooter>
            <DialogCancel variant="ghost" />
            <Button type="submit" size="sm" disabled={!name.trim()}>
              {t('common.save', 'Save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
