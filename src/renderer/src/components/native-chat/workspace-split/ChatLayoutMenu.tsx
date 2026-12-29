import { useRef, useState } from 'react'
import { Bookmark, Columns2, Grid2X2, Rows2, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { isKeyboardOrVirtualFocus } from '@/lib/keyboard/keyboard-input-modality'
import {
  applyChatLayout,
  captureChatLayout,
  chatLayoutKey,
  readChatLayouts,
  type ChatLayout
} from './workspace-chat-layouts'
import { useWorkspaceChatSplitStore, type WorkspaceChatSplit } from './workspace-chat-split'

export function ChatLayoutMenu({ split }: { split: WorkspaceChatSplit }) {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const title = t('workspaceChatSplit.saved', 'Saved layouts')
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button variant="ghost" size="icon-xs" aria-label={title} disabled={split.expanded}>
              <Bookmark />
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent>{title}</TooltipContent>
      </Tooltip>
      <PopoverContent align="end" className="w-72" aria-label={title}>
        <div className="space-y-2 p-3">
          <div className="text-sm font-medium">{title}</div>
          <p className="text-xs text-muted-foreground">
            {t(
              'workspaceChatSplit.scope',
              'Save order and sizes on this device for these workspaces.'
            )}
          </p>
          {open && (
            <LayoutList
              key={chatLayoutKey(split.panes)}
              split={split}
              close={() => setOpen(false)}
            />
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}

function LayoutList({ split, close }: { split: WorkspaceChatSplit; close: () => void }) {
  const t = useTranslate()
  const key = chatLayoutKey(split.panes)
  const nameInput = useRef<HTMLInputElement>(null)
  const [name, setName] = useState('')
  const [deleting, setDeleting] = useState<string | null>(null)
  const [error, setError] = useState('')
  const unavailable = t(
    'workspaceChatSplit.unavailable',
    'Could not access saved layouts on this device.'
  )
  const [list, setList] = useState(() => {
    try {
      const raw = localStorage.getItem(key)
      return { raw, layouts: readChatLayouts(raw, split.panes.length) }
    } catch {
      return null
    }
  })
  if (!list) {
    return (
      <p role="alert" className="text-xs text-destructive">
        {unavailable}
      </p>
    )
  }
  const label = name.trim()
  const normalized = label.normalize('NFC')
  const existing =
    list.layouts.find((item) => item.name === label) ??
    list.layouts.find((item) => item.name.normalize('NFC') === normalized)
  const save = existing
    ? t('workspaceChatSplit.replace', 'Replace')
    : t('workspaceChatSplit.save', 'Save')
  const change = (layouts: ChatLayout[]) => {
    try {
      if (localStorage.getItem(key) !== list.raw) {
        setError(
          t(
            'workspaceChatSplit.changed',
            'Layouts changed in another window. Reopen this menu to refresh.'
          )
        )
        return
      }
      const raw = layouts.length ? JSON.stringify(layouts) : null
      if (raw) {
        localStorage.setItem(key, raw)
      } else {
        localStorage.removeItem(key)
      }
      setList({ raw, layouts })
      setDeleting(null)
      setName('')
      setError('')
      if (isKeyboardOrVirtualFocus()) {
        nameInput.current?.focus({ preventScroll: true })
      }
    } catch {
      setError(unavailable)
    }
  }
  const placeholder = t('workspaceChatSplit.layoutName', 'Layout name')
  return (
    <>
      <form
        className="flex items-center gap-1"
        onSubmit={(event) => {
          event.preventDefault()
          if (label) {
            change([
              captureChatLayout(existing?.name ?? label, split),
              ...list.layouts.filter((item) => item !== existing)
            ])
          }
        }}
      >
        <Input
          ref={nameInput}
          density="compact"
          aria-label={placeholder}
          placeholder={placeholder}
          maxLength={64}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <Button type="submit" size="sm" disabled={!label}>
          {save}
        </Button>
      </form>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      {list.layouts.length > 0 && (
        <div className="scrollbar-sleek max-h-52 overflow-y-auto border-t pt-1">
          {list.layouts.map((item) => {
            const Icon = { horizontal: Columns2, vertical: Rows2, grid: Grid2X2 }[item.layout]
            const confirming = deleting === item.name
            const remove = t('workspaceChatSplit.deleteLayout', 'Delete layout {{name}}', {
              name: item.name
            })
            return (
              <div key={item.name} className="flex items-center gap-1">
                <Button
                  variant="ghost"
                  size="sm"
                  className="min-w-0 flex-1 justify-start"
                  title={item.name}
                  aria-label={t('workspaceChatSplit.applyLayout', 'Apply layout {{name}}', {
                    name: item.name
                  })}
                  onClick={() => {
                    if (useWorkspaceChatSplitStore.getState().split === split) {
                      useWorkspaceChatSplitStore.setState({
                        split: applyChatLayout(item, split.panes)
                      })
                    }
                    close()
                  }}
                >
                  <Icon />
                  <span className="truncate">{item.name}</span>
                </Button>
                {confirming && (
                  <Button
                    variant="destructive"
                    size="xs"
                    onClick={() => change(list.layouts.filter((other) => other !== item))}
                  >
                    {t('workspaceChatSplit.delete', 'Delete')}
                  </Button>
                )}
                {/* Keep the trigger in place so a second activation cancels instead of deleting. */}
                <Button
                  variant={confirming ? 'ghost' : 'ghost-muted-destructive'}
                  size={confirming ? 'xs' : 'icon-xs'}
                  aria-label={confirming ? undefined : remove}
                  title={confirming ? undefined : remove}
                  onClick={() => setDeleting(confirming ? null : item.name)}
                >
                  {confirming ? t('workspaceChatSplit.cancel', 'Cancel') : <Trash2 />}
                </Button>
              </div>
            )
          })}
        </div>
      )}
    </>
  )
}
