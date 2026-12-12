// A bot chat row's title as an input: Enter or blur saves, Escape cancels, an empty or unchanged name reverts.
import type React from 'react'
import { useRef, useState } from 'react'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { botChatRenameCommit } from '../../../../shared/bots/bot-chat-rename'
import { isImeCompositionKeyDown } from '@/lib/text-input/ime/ime-composition-keyboard-event'

export function BotChatTitleEditor({
  title,
  onSave,
  onClose
}: {
  title: string
  onSave: (title: string) => Promise<unknown> | void
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [initialTitle] = useState(title)
  const [value, setValue] = useState(title)
  const doneRef = useRef(false)
  const finish = (save: boolean): void => {
    if (doneRef.current) {
      return
    }
    doneRef.current = true
    const next = save ? botChatRenameCommit(initialTitle, value) : null
    if (next) {
      void onSave(next)
    }
    onClose()
  }
  return (
    <span className="relative z-10 flex min-w-0 flex-1">
      <Input
        autoFocus
        value={value}
        spellCheck={false}
        aria-label={t('bots.chats.renameLabel', 'Rename chat')}
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => setValue(event.target.value)}
        onBlur={() => finish(true)}
        onClick={(event) => event.stopPropagation()}
        onDoubleClick={(event) => event.stopPropagation()}
        onPointerDown={(event) => event.stopPropagation()}
        // Keeps the native text menu (paste) and stops the row's menu from taking focus.
        onContextMenu={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          event.stopPropagation()
          if (isImeCompositionKeyDown(event)) {
            return
          }
          if (event.key === 'Enter') {
            event.preventDefault()
            finish(true)
          } else if (event.key === 'Escape') {
            event.preventDefault()
            finish(false)
          }
        }}
        surface="inline"
        style={{ font: 'inherit' }}
        className="min-w-0 flex-1 select-text"
      />
    </span>
  )
}
