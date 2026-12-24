import type { ComponentProps } from 'react'
import { View } from 'react-native'
import {
  MobileNativeChatComposerAllocation,
  type ComposerAllocationProps
} from './field/MobileNativeChatComposerAllocation'
import { MobileNativeChatComposerSuggestions } from './menus/MobileNativeChatComposerMenu'

export function MobileNativeChatComposerFrame({
  anchorRef,
  fieldRef,
  suggestions,
  children
}: Omit<ComposerAllocationProps, 'hasMenu'> & {
  suggestions: Omit<ComponentProps<typeof MobileNativeChatComposerSuggestions>, 'anchorRef'>
}) {
  return (
    <MobileNativeChatComposerAllocation
      anchorRef={anchorRef}
      fieldRef={fieldRef}
      hasMenu={suggestions.rows.length > 0}
    >
      <View ref={anchorRef} testID="native-chat-composer-group">
        <MobileNativeChatComposerSuggestions anchorRef={anchorRef} {...suggestions} />
        {children}
      </View>
    </MobileNativeChatComposerAllocation>
  )
}
