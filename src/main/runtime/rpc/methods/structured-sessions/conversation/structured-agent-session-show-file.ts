// `agentSession.showFile` — an agent puts a picture or a player in its own chat.

import { randomUUID } from 'node:crypto'
import {
  NATIVE_CHAT_SHOWN_FILE_TOOL,
  nativeChatOutputFileKind,
  nativeChatOutputFiles
} from '../../../../../../shared/native-chat/media/native-chat-output-files'
import { ShowFileParams } from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-show-file-params'
import { defineMethod } from '../../../core'
import { requireInstalledStructuredHost } from '../creation/structured-agent-session-gate'

export const STRUCTURED_AGENT_SESSION_SHOW_FILE_METHODS = [
  defineMethod({
    name: 'agentSession.showFile',
    permission: 'workspace',
    share: 'not-shared',
    params: ShowFileParams,
    handler: async ({ sessionId, path }, ctx) => {
      const host = await requireInstalledStructuredHost(ctx, sessionId)
      // The file itself is checked when a client reads it, by the rules for any file a chat names.
      if (!nativeChatOutputFileKind(path)) {
        throw new Error('A chat can only show local image, audio and video files.')
      }
      const destination = await host.captureAgentStartDestination(sessionId)
      const body = {
        kind: 'tool-call' as const,
        name: NATIVE_CHAT_SHOWN_FILE_TOOL,
        input: { path },
        state: 'completed' as const,
        ...nativeChatOutputFiles([path])
      }
      const written =
        destination !== null &&
        (await host.appendAgentStart(
          destination,
          { body, messageId: `shown-file:${randomUUID()}` },
          Date.now()
        ))
      if (!written) {
        throw new Error('agent_session_identity_required')
      }
      return { path }
    }
  })
]
