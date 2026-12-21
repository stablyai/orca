import type { RefObject } from 'react'
import {
  Bold,
  Code,
  Heading,
  Italic,
  Link,
  List,
  ListOrdered,
  Quote,
  SquareCode,
  Strikethrough,
  type LucideIcon
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { formatKeybindingList } from '../../../../../../../shared/keybindings/formatting'
import {
  markdownFormatEdit,
  type MarkdownFormat
} from '../../../../../../../shared/native-chat/input/composer/native-chat-markdown-format-edits'
import type { NativeChatComposerInput } from '../native-chat-composer-input'

type FormatButton = { format: MarkdownFormat; icon: LucideIcon; label: string; chord?: string }

function formatGroups(t: ReturnType<typeof useTranslate>): FormatButton[][] {
  return [
    [
      {
        format: 'bold',
        icon: Bold,
        label: t('components.native-chat.composer.format.bold', 'Bold'),
        chord: 'Mod+B'
      },
      {
        format: 'italic',
        icon: Italic,
        label: t('components.native-chat.composer.format.italic', 'Italic'),
        chord: 'Mod+I'
      },
      {
        format: 'strike',
        icon: Strikethrough,
        label: t('components.native-chat.composer.format.strike', 'Strikethrough'),
        chord: 'Mod+Shift+X'
      },
      {
        format: 'code',
        icon: Code,
        label: t('components.native-chat.composer.format.code', 'Inline code')
      },
      {
        format: 'link',
        icon: Link,
        label: t('components.native-chat.composer.format.link', 'Link'),
        chord: 'Mod+K'
      }
    ],
    [
      {
        format: 'heading',
        icon: Heading,
        label: t('components.native-chat.composer.format.heading', 'Heading')
      },
      {
        format: 'bulletList',
        icon: List,
        label: t('components.native-chat.composer.format.bulletList', 'Bulleted list')
      },
      {
        format: 'orderedList',
        icon: ListOrdered,
        label: t('components.native-chat.composer.format.orderedList', 'Numbered list')
      },
      {
        format: 'quote',
        icon: Quote,
        label: t('components.native-chat.composer.format.quote', 'Quote')
      },
      {
        format: 'codeBlock',
        icon: SquareCode,
        label: t('components.native-chat.composer.format.codeBlock', 'Code block')
      }
    ]
  ]
}

/** Buttons that write Markdown around the composer's selection; shown while it styles Markdown. */
export function NativeChatComposerFormatToolbar({
  inputRef,
  disabled
}: {
  inputRef: RefObject<NativeChatComposerInput | null>
  disabled: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const enabled = useAppStoreKey(
    'settings',
    (settings) => settings?.nativeChatComposerMarkdown !== false
  )
  if (!enabled) {
    return null
  }
  const groups = formatGroups(t)
  const apply = (format: MarkdownFormat): void => {
    const input = inputRef.current
    if (!input?.applyTextEdit || input.disabled || input.composing) {
      return
    }
    const edit = markdownFormatEdit(input.value, input.selectionStart, input.selectionEnd, format)
    if (edit.changes.length > 0) {
      input.applyTextEdit(edit)
    }
    input.focus()
  }
  return (
    <div
      role="toolbar"
      aria-label={t('components.native-chat.composer.format.toolbar', 'Formatting')}
      className="flex flex-wrap items-center px-1 pb-0.5"
    >
      {groups.map((group, index) => (
        <div key={group[0].format} className="flex items-center">
          {group.map(({ format, icon: Icon, label, chord }) => {
            const hint = chord ? formatKeybindingList([chord], getShortcutPlatform()) : null
            return (
              <Tooltip key={format}>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost-muted"
                    size="icon-xs"
                    aria-label={label}
                    disabled={disabled}
                    // Keep the composer's focus and selection: the click formats what is selected.
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => apply(format)}
                    className="pointer-coarse:size-9"
                  >
                    <Icon />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="top" sideOffset={4}>
                  {hint ? `${label} ${hint}` : label}
                </TooltipContent>
              </Tooltip>
            )
          })}
          {/* After the group, so a narrow bar wraps without a separator leading the next row. */}
          {index < groups.length - 1 ? (
            <div aria-hidden className="bg-border mx-0.5 h-4 w-px" />
          ) : null}
        </div>
      ))}
    </div>
  )
}
