import { memo } from 'react'
import { StyleSheet } from 'react-native'
import {
  Bold,
  ChevronDown,
  Code2,
  FileCode2,
  Heading,
  Heading1,
  Heading2,
  Heading3,
  ImageIcon,
  Italic,
  Keyboard,
  Link,
  List,
  ListOrdered,
  ListTodo,
  Quote,
  Strikethrough
} from 'lucide-react-native'
import { ScrollView, View } from '../../ui/primitives'
import { IconButton } from '../../ui/components/IconButton'
import { ICON_STROKE, type UiIcon } from '../../ui/icon'
import type { Translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useKeyboardPersistingTaps } from '../../platform/keyboard/keyboard-persisting-taps'
import type { MobileRichMarkdownCommand } from './mobile-rich-markdown-editor-contract'

type ToolbarItem = {
  command: MobileRichMarkdownCommand | 'heading'
  label: (t: Translate) => string
  icon: UiIcon
}

// The everyday styles first; the rest scroll in. Heading is one button that steps through the levels.
const TOOLBAR_ITEMS: ToolbarItem[] = [
  { command: 'bold', label: (t) => t('components.richMarkdownToolbar.bold', 'Bold'), icon: Bold },
  {
    command: 'italic',
    label: (t) => t('components.richMarkdownToolbar.italic', 'Italic'),
    icon: Italic
  },
  {
    command: 'strike',
    label: (t) => t('components.richMarkdownToolbar.strike', 'Strike'),
    icon: Strikethrough
  },
  {
    command: 'heading',
    label: (t) => t('components.richMarkdownToolbar.heading', 'Heading'),
    icon: Heading
  },
  {
    command: 'bulletList',
    label: (t) => t('components.richMarkdownToolbar.bulletList', 'Bullet list'),
    icon: List
  },
  {
    command: 'taskList',
    label: (t) => t('components.richMarkdownToolbar.checklist', 'Checklist'),
    icon: ListTodo
  },
  {
    command: 'inlineCode',
    label: (t) => t('components.richMarkdownToolbar.inlineCode', 'Inline code'),
    icon: Code2
  },
  { command: 'link', label: (t) => t('components.richMarkdownToolbar.link', 'Link'), icon: Link },
  {
    command: 'orderedList',
    label: (t) => t('components.richMarkdownToolbar.numberedList', 'Numbered list'),
    icon: ListOrdered
  },
  {
    command: 'quote',
    label: (t) => t('components.richMarkdownToolbar.quote', 'Quote'),
    icon: Quote
  },
  {
    command: 'codeBlock',
    label: (t) => t('components.richMarkdownToolbar.codeBlock', 'Code block'),
    icon: FileCode2
  },
  {
    command: 'image',
    label: (t) => t('components.richMarkdownToolbar.image', 'Image'),
    icon: ImageIcon
  }
]

const HEADING_LEVELS: { command: MobileRichMarkdownCommand; icon: UiIcon }[] = [
  { command: 'heading1', icon: Heading1 },
  { command: 'heading2', icon: Heading2 },
  { command: 'heading3', icon: Heading3 }
]

/** H1 -> H2 -> H3 -> body, starting at H1 outside a heading; the icon names the current level. */
function headingStep(active: readonly MobileRichMarkdownCommand[]) {
  const level = HEADING_LEVELS.findIndex((entry) => active.includes(entry.command))
  return {
    icon: level === -1 ? Heading : HEADING_LEVELS[level].icon,
    lit: level !== -1,
    next: level === -1 ? 'heading1' : (HEADING_LEVELS[level + 1]?.command ?? 'paragraph')
  } satisfies { icon: UiIcon; lit: boolean; next: MobileRichMarkdownCommand }
}

/** The format row that rides above the keyboard while the note is being edited. */
export const MobileRichMarkdownToolbar = memo(function MobileRichMarkdownToolbar({
  active,
  onCommand,
  onDismissKeyboard
}: {
  active: readonly MobileRichMarkdownCommand[]
  onCommand: (command: MobileRichMarkdownCommand) => void
  onDismissKeyboard: () => void
}) {
  const t = useMobileTranslation()
  // A tap on a button must not take the caret, or the row would vanish under the finger.
  const keepsKeyboard = useKeyboardPersistingTaps('always')
  const heading = headingStep(active)
  return (
    <View ref={keepsKeyboard} className="bg-background">
      <View className="bg-separator" style={{ height: StyleSheet.hairlineWidth }} />
      <View className="h-11 flex-row items-center px-1">
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          className="min-w-0 flex-1"
          contentContainerClassName="items-center"
          keyboardShouldPersistTaps="always"
        >
          {TOOLBAR_ITEMS.map((item) => {
            const { command } = item
            return (
              <IconButton
                key={command}
                icon={command === 'heading' ? heading.icon : item.icon}
                accessibilityLabel={item.label(t)}
                selected={command === 'heading' ? heading.lit : active.includes(command)}
                onPress={() => onCommand(command === 'heading' ? heading.next : command)}
              />
            )
          })}
        </ScrollView>
        <View className="h-6 bg-separator" style={{ width: StyleSheet.hairlineWidth }} />
        <IconButton
          icon={DismissKeyboardGlyph}
          accessibilityLabel={t('session.accessoryKeys.dismissKeyboard', 'Dismiss keyboard')}
          onPress={onDismissKeyboard}
        />
      </View>
    </View>
  )
})

/** The terminal key row's dismiss key: a keyboard with a chevron under it. */
function DismissKeyboardGlyph({
  color,
  strokeWidth = ICON_STROKE
}: {
  color?: string
  strokeWidth?: number
}) {
  return (
    <View className="size-6 items-center">
      <Keyboard size={20} color={color} strokeWidth={strokeWidth} />
      <View className="absolute -bottom-1.5">
        <ChevronDown size={16} color={color} strokeWidth={strokeWidth} />
      </View>
    </View>
  )
}
