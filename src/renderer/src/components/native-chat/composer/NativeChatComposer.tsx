import { NativeChatTextAttachmentScope } from '../media/text/NativeChatTextAttachments'
import { forwardRef } from 'react'
import { NativeChatComposerPane } from './NativeChatComposerPane'
import { useNativeChatComposerStructuredTransport } from './submit/native-chat-structured-composer-transport'
import type { NativeChatComposerProps } from './native-chat-composer-types'
import type { NativeChatComposerHandle } from '@/store/native-chat/mounted-composers/native-chat-composer-handle'

export const NativeChatComposer = forwardRef<NativeChatComposerHandle, NativeChatComposerProps>(
  function NativeChatComposer(props, ref): React.JSX.Element {
    const structuredTransport = useNativeChatComposerStructuredTransport(
      props.structuredTransport,
      !props.editSession && !props.launchPrompt && !props.workspacePending
    )
    return (
      <NativeChatTextAttachmentScope enabled draftScopeKey={props.draftScopeKey ?? props.paneKey}>
        <NativeChatComposerPane {...props} structuredTransport={structuredTransport} ref={ref} />
      </NativeChatTextAttachmentScope>
    )
  }
)
