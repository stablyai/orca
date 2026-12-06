import { Text } from '../../../../ui/components/Text'

/**
 * The idle pill's placeholder, held to one line: an empty field sizes itself to its placeholder, so a
 * long one would wrap past the pill's edge. The field carries the text as its label.
 */
export function MobileNativeChatComposerPillPlaceholder({ text }: { text: string }) {
  return (
    <Text
      numberOfLines={1}
      tone="faint"
      // Taps pass through to the field.
      className="pointer-events-none absolute top-0 left-0 min-h-[30px] w-full px-1.5 py-0.5"
      aria-hidden
    >
      {text}
    </Text>
  )
}
