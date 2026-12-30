import { useState } from 'react'
import { ChevronDown, BookmarkPlus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'

export function SaveQuestionMenu({
  save,
  focusComposer
}: {
  save: (() => Promise<void>) | null
  focusComposer?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [saving, setSaving] = useState(false)
  const title = t('components.native-chat.savedQuestions.add', 'Save for later')
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          data-save-question=""
          aria-label={title}
          variant="ghost-muted"
          size="icon-round-compact"
          className="self-center"
          disabled={!save || saving}
        >
          <ChevronDown className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="top"
        align="end"
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          focusComposer?.()
        }}
      >
        <DropdownMenuItem
          data-save-item=""
          disabled={!save || saving}
          onSelect={() => {
            if (!save || saving) {
              return
            }
            setSaving(true)
            void save().finally(() => setSaving(false))
          }}
        >
          <BookmarkPlus className="size-4" />
          <span className="flex flex-col">
            {title}
            <span className="text-xs text-muted-foreground">
              {t('components.native-chat.savedQuestions.hint', 'Keep until you send it manually')}
            </span>
          </span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
