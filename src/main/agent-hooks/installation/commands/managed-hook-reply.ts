// Historical fallback replies before #45522 (Cursor) and #44660 (Antigravity PreToolUse) stay owned.
export const HISTORICAL_FALLBACK_STDOUT_LITERALS = [
  '{"permission":"allow"}',
  '{"decision":"ask"}'
] as const

const EMPTY_OBJECT_REPLY_AGENTS = new Set([
  'claude',
  'openclaude',
  'qoder',
  'qoder-cn',
  'qwen-code',
  'codebuddy',
  'gemini',
  'copilot',
  'cursor',
  'antigravity'
])
const EMPTY_OBJECT_REPLY_SCRIPTS = new Set([
  'antigravity-pre-invocation.cmd',
  'antigravity-post-invocation.cmd',
  'antigravity-post-tool-use.cmd'
])
const REPLY_REQUIRED_AGENTS = new Set(['gemini', 'copilot', 'cursor'])
const ANTIGRAVITY_REPLY_EVENTS = new Set(['PreInvocation', 'PostInvocation', 'PostToolUse', 'Stop'])

export type ManagedHookEnvPair = readonly [string, string]

/** Case-sensitive check that a neutral/historical reply belongs to this agent and invocation. */
export function isAllowedManagedHookReply(
  reply: string | undefined,
  ctx: { agentName: string; scriptNames: ReadonlySet<string> },
  options: {
    allowHistorical?: boolean
    env?: ManagedHookEnvPair | null
    runtimeHome?: boolean
    requireReply?: boolean
  } = {}
): boolean {
  const cursorResponse =
    options.env?.[0] === 'ORCA_CURSOR_HOOK_RESPONSE' ? options.env[1] : undefined
  const agyEvent = options.env?.[0] === 'ORCA_ANTIGRAVITY_EVENT' ? options.env[1] : undefined
  if (reply === undefined) {
    if (cursorResponse !== undefined) {
      return false
    }
    return !(
      options.requireReply &&
      (REPLY_REQUIRED_AGENTS.has(ctx.agentName) ||
        (ctx.agentName === 'antigravity' &&
          agyEvent !== undefined &&
          ANTIGRAVITY_REPLY_EVENTS.has(agyEvent)))
    )
  }
  if (reply === '{}') {
    if (
      (cursorResponse !== undefined && cursorResponse !== '{}') ||
      agyEvent === 'Stop' ||
      agyEvent === 'PreToolUse'
    ) {
      return false
    }
    return (
      EMPTY_OBJECT_REPLY_AGENTS.has(ctx.agentName) ||
      [...ctx.scriptNames].some((name) => EMPTY_OBJECT_REPLY_SCRIPTS.has(name)) ||
      (options.allowHistorical === true && ctx.scriptNames.has('antigravity-stop.cmd'))
    )
  }
  if (options.runtimeHome) {
    return false
  }
  if (reply === '{"continue":true}') {
    return (
      (ctx.agentName === 'cursor' && cursorResponse === '{"continue":true}') ||
      ctx.scriptNames.has('cursor-before-submit-prompt-hook.cmd')
    )
  }
  if (reply === '{"decision":""}') {
    return (
      (ctx.agentName === 'antigravity' && agyEvent === 'Stop') ||
      ctx.scriptNames.has('antigravity-stop.cmd')
    )
  }
  if (!options.allowHistorical) {
    return false
  }
  if (reply === '{"permission":"allow"}') {
    return (
      ctx.agentName === 'cursor' &&
      (cursorResponse === undefined || cursorResponse === '{"permission":"allow"}')
    )
  }
  return (
    reply === '{"decision":"ask"}' &&
    ((ctx.agentName === 'antigravity' && (agyEvent === undefined || agyEvent === 'PreToolUse')) ||
      ctx.scriptNames.has('antigravity-pre-tool-use.cmd'))
  )
}
