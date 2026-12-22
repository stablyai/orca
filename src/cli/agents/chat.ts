import type { CommandHandler } from '../dispatch/dispatch'
import { getPresentNonBlankStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { localFile } from '../slack/slack-action-files'
import { normalizeAgentReference } from '../tab-reference/copied-tab-reference'
import { parseOrcaSessionAddress } from '../../shared/agent-session/identity/orca-session-address'
import { MEDIA_PREVIEW_MAX_BYTES } from '../../shared/file-preview/media-mime-types'
import { nativeChatOutputFileKind } from '../../shared/native-chat/media/native-chat-output-files'
import { formatBytes } from '../../shared/text/format-bytes'
import { readInjectedAgentSessionId } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'

type ChatRenameResult = { name: string | null; applied: boolean }

export const CHAT_HANDLERS: Record<string, CommandHandler> = {
  'chat rename': async ({ flags, client, json }) => {
    const name = getRequiredStringFlag(flags, 'name')
    // An empty --session must not fall back to this chat; the injected id is local-only.
    const rawSessionId =
      getPresentNonBlankStringFlag(flags, 'session') ??
      (client.isRemote ? undefined : readInjectedAgentSessionId())
    if (!rawSessionId) {
      throw new RuntimeClientError(
        'invalid_argument',
        client.isRemote
          ? 'Missing required --session: on a paired host, name the chat by its session id.'
          : 'Missing required --session: this is not running inside a chat, so name the chat by its session id.'
      )
    }
    // Accept copied chat tab IDs and the `orca_session_id:` address `orca agent list` prints.
    const reference = normalizeAgentReference(rawSessionId)
    const sessionId = parseOrcaSessionAddress(reference) ?? reference
    const result = await client
      .call<ChatRenameResult>('agentSession.rename', { sessionId, name })
      .catch((error: unknown) => {
        throw explainRefusal(error, sessionId, 'rename chats')
      })
    if (!result.result.applied) {
      throw new RuntimeClientError('invalid_argument', 'Not renamed: the name has no visible text.')
    }
    printResult(result, json, (value) => `Renamed chat to "${value.name}".`)
  },
  'chat show': async ({ flags, client, cwd, json }) => {
    const typed = getRequiredStringFlag(flags, 'file')
    const sessionId = client.isRemote ? undefined : readInjectedAgentSessionId()
    if (!sessionId) {
      throw new RuntimeClientError(
        'invalid_argument',
        client.isRemote
          ? 'chat show reads a file on this machine, so it cannot show one in a chat on a paired host.'
          : 'This is not running inside an Orca chat. Link the file in your reply instead.'
      )
    }
    const { path, name, size } = await localFile(cwd, typed)
    const kind = nativeChatOutputFileKind(path)
    if (!kind) {
      throw new RuntimeClientError(
        'invalid_argument',
        `A chat can't show ${name}. Use a video, audio or PNG, JPEG, GIF, WebP or BMP file on this machine.`
      )
    }
    if (kind === 'media' && size > MEDIA_PREVIEW_MAX_BYTES) {
      throw new RuntimeClientError(
        'invalid_argument',
        `${name} is ${formatBytes(size)}; a chat plays files up to ${formatBytes(MEDIA_PREVIEW_MAX_BYTES)}.`
      )
    }
    const result = await client
      .call<{ path: string }>('agentSession.showFile', { sessionId, path })
      .catch((error: unknown) => {
        throw explainRefusal(error, sessionId, 'show files in chats')
      })
    printResult(result, json, () => `Showed ${name} in the chat.`)
  }
}

// The host answers with bare wire codes; say what they mean for this command.
function explainRefusal(error: unknown, sessionId: string, action: string): unknown {
  if (!(error instanceof RuntimeClientError)) {
    return error
  }
  if (error.message === 'agent_session_identity_required') {
    return new RuntimeClientError(
      'agent_session_identity_required',
      `No chat with session id ${sessionId} on this host.`
    )
  }
  if (
    error.message === 'structured_agent_session_unsupported' ||
    error.code === 'method_not_found'
  ) {
    return new RuntimeClientError(
      'incompatible_runtime',
      `This Orca host cannot ${action} from the CLI. Update Orca on that host, or check that it has chats turned on.`
    )
  }
  return error
}
