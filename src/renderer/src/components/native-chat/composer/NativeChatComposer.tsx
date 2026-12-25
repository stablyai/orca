import { NativeChatTextAttachmentScope } from '../media/text/NativeChatTextAttachments'
import { forwardRef } from 'react'
import { NativeChatComposerPane } from './NativeChatComposerPane'
import { useNativeChatComposerStructuredTransport } from './submit/native-chat-structured-composer-transport'
import type {
  NativeChatComposerHandle,
  NativeChatComposerProps
} from './native-chat-composer-types'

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
