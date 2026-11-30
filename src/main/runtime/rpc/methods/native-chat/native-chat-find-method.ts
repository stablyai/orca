import { NativeChatFind } from '../../../../../shared/rpc-contract/native-chat/native-chat-params'
import { nativeChatTranscriptPathOnExecutionHost } from '../../../../native-chat/transcript-filesystem/ssh-transcript-path'
import { defineStreamingMethod } from '../../core'

export const NATIVE_CHAT_FIND_METHOD = defineStreamingMethod({
  name: 'nativeChat.find',
  permission: 'workspace',
  params: NativeChatFind,
  handler: async (params, { runtime, signal }, emit) => {
    const { nativeChatTranscriptFind } =
      await import('../../../../native-chat/transcript-find/native-chat-transcript-find')
    signal?.throwIfAborted()
    const rows = runtime.getAgentRowsForProviderSession(params.agent, {
      key: 'session_id',
      id: params.sessionId
    })
    const transcriptPath = nativeChatTranscriptPathOnExecutionHost(
      rows,
      params.sessionId,
      params.transcriptPath
    )
    emit(await nativeChatTranscriptFind().find({ ...params, transcriptPath }, signal))
  }
})
