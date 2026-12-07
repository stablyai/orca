import { join } from 'node:path'
import { restoreManagedScript } from '../agent-hooks/installation/scripts/managed-hook-script-refresh'
import { HOOK_PARENT_CAPTURE } from '../agent-hooks/installation/scripts/hook-process-capture'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import { quotePosixShell } from '../../shared/shell/launch/shell-argument-quoting'
import {
  findAgentExecutableIndex,
  isAgentExecutableToken,
  withArgsAfterAgentExecutable
} from '../../shared/agent-launch/startup/agent-executable-args'
import { ANTIGRAVITY_TUI_CONVERSATION_EVENT } from '../../shared/agent-hook-listener/providers/antigravity/antigravity-event-rules'
import { getManagedScript } from './hook-script'
import { readAntigravityCliSettings } from './antigravity-cli-settings'
import { antigravityUserHome } from './antigravity-chat-user-skills'

const CONVERSATION_FROM_STATUS = String.raw`
let input = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  input += chunk
  if (input.length > 65536) process.exit(0)
})
process.stdin.on('end', () => {
  try {
    const { agent_state, conversation_id } = JSON.parse(input)
    if (agent_state !== 'idle' || typeof conversation_id !== 'string' ||
        !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(conversation_id)) return
    process.stdout.write(JSON.stringify({ conversationId: conversation_id }))
  } catch {}
})`

function antigravityTerminalConversationScript(): string {
  return [
    '#!/bin/sh',
    'if [ -z "${ORCA_AGENT_LAUNCH_TOKEN:-}" ] || [ -z "${ORCA_PANE_KEY:-}" ]; then exit 0; fi',
    // Bun must not load configuration or dotenv files from the terminal's workspace.
    'cd "${0%/*}" || exit 0',
    `payload=$(ELECTRON_RUN_AS_NODE=1 BUN_BE_BUN=1 BUN_OPTIONS= ${quotePosixShell(process.execPath)} -e ${quotePosixShell(CONVERSATION_FROM_STATUS)} 2>/dev/null)`,
    '[ -n "$payload" ] || exit 0',
    `export ORCA_ANTIGRAVITY_EVENT=${ANTIGRAVITY_TUI_CONVERSATION_EVENT}`,
    'printf "%s" "$payload" | (',
    getManagedScript('posix'),
    ') >/dev/null',
    ''
  ].join('\n')
}

export async function withAntigravityTerminalConversation(
  command: string,
  env: Readonly<Record<string, string>>
): Promise<string> {
  const settings = await readAntigravityCliSettings(antigravityUserHome({ ...process.env, ...env }))
  if (!settings || (settings.hasTitle && settings.hasStatusLine)) {
    return command
  }
  const script = join(
    getProfileUserDataPath(),
    'agent-hooks',
    'antigravity-terminal-conversation.sh'
  )
  const setting = settings.hasStatusLine ? 'title' : 'statusLine'
  const override = JSON.stringify({
    [setting]: {
      type: 'command',
      command: `${HOOK_PARENT_CAPTURE}exec /bin/sh ${quotePosixShell(script)}`,
      ...(setting === 'statusLine' ? { stack_with_default: true } : {})
    }
  })
  const launch = withArgsAfterAgentExecutable(
    command,
    'posix',
    (tokens, shell) => {
      const index = findAgentExecutableIndex(tokens, shell, (token) =>
        isAgentExecutableToken(token, ['agy'])
      )
      const args = tokens.slice(index + 1)
      return index < 0 ||
        (args[0] !== undefined && !args[0].startsWith('-')) ||
        args.some((token) =>
          /^--?(?:settings|p|print|prompt|gemini_dir|app_data_dir)(?:=|$)/.test(token)
        )
        ? -1
        : index
    },
    ` --settings ${quotePosixShell(override)}`
  )
  if (!launch) {
    return command
  }
  try {
    await restoreManagedScript(script, antigravityTerminalConversationScript())
    return launch
  } catch {
    return command
  }
}
