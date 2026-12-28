import { NativeChatTextAttachmentScope } from '../media/text/NativeChatTextAttachments'
import { forwardRef } from 'react'
import {
  NativeChatPluginComposerItems,
  nativeChatSessionModel,
  useNativeChatPluginComposerItems
} from './controls/use-native-chat-plugin-composer-items'
import { NativeChatComposerPane } from './NativeChatComposerPane'
import { useNativeChatComposerStructuredTransport } from './submit/native-chat-structured-composer-transport'
import type { NativeChatComposerProps } from './native-chat-composer-types'
import type { NativeChatComposerHandle } from '@/store/native-chat/mounted-composers/native-chat-composer-handle'

export const NativeChatComposer = forwardRef<NativeChatComposerHandle, NativeChatComposerProps>(
  function NativeChatComposer(props, ref): React.JSX.Element {
    const live = !props.editSession && !props.launchPrompt && !props.workspacePending
    const structuredTransport = useNativeChatComposerStructuredTransport(
      props.structuredTransport,
      live
    )
    const chat = live && !structuredTransport?.sessionPending ? structuredTransport : undefined
    const items = useNativeChatPluginComposerItems(
      {
        sessionId: chat?.sessionId,
        agent: props.agent,
        runtime: chat?.runtime,
        model: nativeChatSessionModel(chat?.optionSnapshot)
      },
      props.isWorking ?? false
    )
    return (
      <NativeChatTextAttachmentScope enabled draftScopeKey={props.draftScopeKey ?? props.paneKey}>
        <NativeChatPluginComposerItems.Provider value={items}>
          <NativeChatComposerPane {...props} structuredTransport={structuredTransport} ref={ref} />
        </NativeChatPluginComposerItems.Provider>
      </NativeChatTextAttachmentScope>
    )
  }
)
