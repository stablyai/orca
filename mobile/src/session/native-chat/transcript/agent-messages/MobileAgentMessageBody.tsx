import type { ComponentProps } from 'react'
import { Platform, View } from 'react-native'
import { NATIVE_CHAT_SELECT_ALL_BOUNDARY_DATASET } from '../../../../../../src/shared/native-chat/input/selection/native-chat-select-all-boundary'
import { MobileNativeChatMarkdown } from '../message-content/MobileNativeChatMarkdown'

const BODY_BOUNDARY_PROPS = { dataSet: NATIVE_CHAT_SELECT_ALL_BOUNDARY_DATASET }

export function MobileAgentMessageBody(
  props: Omit<ComponentProps<typeof MobileNativeChatMarkdown>, 'rangeSelectable'>
): React.JSX.Element {
  const body = <MobileNativeChatMarkdown {...props} rangeSelectable />
  return Platform.OS === 'web' ? <View {...BODY_BOUNDARY_PROPS}>{body}</View> : body
}
