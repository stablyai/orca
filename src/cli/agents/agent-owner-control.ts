import type { CommandHandler } from '../dispatch/dispatch'
import { ORCA_SESSION_ADDRESS_PREFIX } from '#shared/agent-session/identity/orca-session-address-prefix'
import { getRequiredStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import type { PermissionListResult } from '#shared/agent-conversations/agent-owner-control-contracts'

/** The key comes on stdin only: an argument or environment variable shows in the process list. */
async function readOwnerKey(
  input: AsyncIterable<unknown> & { isTTY?: boolean } = process.stdin
): Promise<string> {
  let text = ''
  if (!input.isTTY) {
    for await (const chunk of input) {
      text += String(chunk)
      if (text.length > 1024) {
        break
      }
    }
  }
  const key = text.trim()
  if (!key) {
    throw new RuntimeClientError('invalid_argument', 'Pipe the owner control key on stdin.')
  }
  return key
}

/** Only this computer's Orca: the key never travels to a paired host. */
function requireLocal(flags: Map<string, string | boolean>, client: { isRemote: boolean }) {
  // isRemote covers --environment, --pairing-code and their ORCA_* variables.
  if (client.isRemote || flags.has('pairing-code')) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Owner control works only on this computer; drop --environment, --pairing-code, ORCA_ENVIRONMENT, ORCA_PAIRING_CODE and ORCA_REMOTE_PAIRING.'
    )
  }
}

/** Shows control and direction characters as \\uXXXX, as --json does: none is obeyed or hidden. */
function visible(text: string): string {
  return text.replaceAll(
    /[^\n\t\P{Cc}]|[\p{Cf}\u2028\u2029]/gu,
    (char) => `\\u${char.codePointAt(0)!.toString(16).padStart(4, '0')}`
  )
}

const oneLine = (text: string): string => visible(text).replaceAll('\n', '\\n')

/** Indented, so text an agent wrote can never start a line that reads as Orca's own. */
const indented = (text: string): string => visible(text).replaceAll(/^/gm, '  ')

function formatPermissions({ permissions, unreadableChats }: PermissionListResult): string {
  const text =
    permissions
      .map(({ id, orcaSessionId, workspace, request }) =>
        [
          `permission ${oneLine(id)}: ${oneLine(request.title)}`,
          ...[
            `Agent: ${ORCA_SESSION_ADDRESS_PREFIX}${orcaSessionId}`,
            `Workspace: ${workspace}`,
            request.detail,
            request.description,
            request.toolName && `Tool: ${request.toolName}`,
            request.decisionReason && `Reason: ${request.decisionReason}`,
            request.blockedPath && `Blocked path: ${request.blockedPath}`,
            request.personOnly && 'Only a person looking at Orca may allow this.'
          ].flatMap((text) => (text ? [indented(text)] : []))
        ].join('\n')
      )
      .join('\n') ||
    (unreadableChats.length
      ? 'No pending permissions in the chats Orca could read.'
      : 'No pending permissions.')
  const unreadable = unreadableChats.map(
    (id) => `Incomplete: could not read chat ${ORCA_SESSION_ADDRESS_PREFIX}${oneLine(id)}`
  )
  return [text, ...unreadable].join('\n')
}

function answer(decision: 'allow' | 'deny'): CommandHandler {
  return async ({ flags, client, json }) => {
    requireLocal(flags, client)
    const id = getRequiredStringFlag(flags, 'id')
    const key = await readOwnerKey()
    const response = await client.call('permission.answer', { id, key, decision })
    printResult(response, json, () => `${decision === 'allow' ? 'Allowed once' : 'Denied'}.`)
  }
}

export const AGENT_OWNER_CONTROL_HANDLERS: Record<string, CommandHandler> = {
  'permission list': async ({ flags, client, json }) => {
    requireLocal(flags, client)
    const response = await client.call('permission.list', { key: await readOwnerKey() })
    printResult(response, json, formatPermissions)
  },
  'permission allow': answer('allow'),
  'permission deny': answer('deny')
}
