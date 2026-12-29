import {
  AUTO_COMPACT_WINDOW_OPTION_ID,
  DEFAULT_AUTO_COMPACT_WINDOW,
  normalizeAutoCompactWindow
} from '#shared/agent-session/options/auto-compact-window'
import { readEnvironmentVariable } from '#shared/shell/launch/environment-overlay'
import { asPlainRecord } from '#shared/validation/plain-record'
import type { StructuredAgentSessionAdapter } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import {
  CLAUDE_AUTOCOMPACT_FLAG,
  CLAUDE_CACHED_FLAG_CHECK_BUDGET_MS,
  CLAUDE_CLI_FLAG_PROBE_KILL_AFTER_MS,
  type ClaudeCliFlagFact
} from '../../cli-capabilities/claude-cli-flag-support'
import { keptClaudeAgentRelay } from '../../relay/claude-kept-agent-connection'
import type { ClaudeSession } from '../claude-structured-session-state'
import type { ClaudeStructuredSdkOptions } from './claude-structured-launch-resolution'

const AUTOCOMPACT_ARG = 'autocompact'
const AUTO_COMPACT_WINDOW_ENV = 'CLAUDE_CODE_AUTO_COMPACT_WINDOW'

export type ClaudeAutoCompactWindowLaunch = {
  /** The `--autocompact` value this process started with: null without the flag, undefined when
   *  an earlier build launched it and noted neither. */
  launched?: string | null
  /** The one the agent's Arguments ask for, which a chat back on the default uses. */
  configured?: string
  flag: ClaudeCliFlagFact
  /** CLAUDE_CODE_AUTO_COMPACT_WINDOW outranks the flag, so no pick can take effect. */
  environmentOverride?: true
}

function setsWindow(value: unknown): boolean {
  return Number.parseFloat(String(value)) > 0
}

/** Claude applies the `env` in its own settings over the process environment. */
export function observeClaudeSettingsAutoCompactWindow(
  session: Pick<ClaudeSession, 'autoCompactWindow'>,
  settings: unknown
): void {
  const env = asPlainRecord(asPlainRecord(asPlainRecord(settings)?.effective)?.env)
  const value = env?.[AUTO_COMPACT_WINDOW_ENV]
  if (!session.autoCompactWindow || value === undefined) {
    return
  }
  if (setsWindow(value)) {
    session.autoCompactWindow.environmentOverride = true
  } else {
    delete session.autoCompactWindow.environmentOverride
  }
}

function chosenWindow(saved: Readonly<Record<string, string>> | undefined): string | undefined {
  const value = saved?.[AUTO_COMPACT_WINDOW_OPTION_ID]
  return value === undefined || value === DEFAULT_AUTO_COMPACT_WINDOW ? undefined : value
}

/** The chat's saved window replaces a configured flag, which Claude would otherwise read twice. */
export function withClaudeAutoCompactWindow(
  options: ClaudeStructuredSdkOptions,
  input: {
    saved: Readonly<Record<string, string>> | undefined
    flag: ClaudeCliFlagFact
    env: Readonly<Record<string, string | undefined>> | undefined
  }
): { sdkOptions: ClaudeStructuredSdkOptions; autoCompactWindow: ClaudeAutoCompactWindowLaunch } {
  const argument = options.extraArgs?.[AUTOCOMPACT_ARG]
  const configured =
    typeof argument === 'string' ? (normalizeAutoCompactWindow(argument) ?? undefined) : undefined
  const chosen = input.flag === 'supported' ? chosenWindow(input.saved) : undefined
  return {
    sdkOptions:
      chosen === undefined
        ? options
        : { ...options, extraArgs: { ...options.extraArgs, [AUTOCOMPACT_ARG]: chosen } },
    autoCompactWindow: {
      flag: input.flag,
      launched: chosen ?? configured ?? null,
      ...(configured === undefined ? {} : { configured }),
      ...(setsWindow(readEnvironmentVariable(input.env ?? {}, AUTO_COMPACT_WINDOW_ENV))
        ? { environmentOverride: true }
        : {})
    }
  }
}

/** A launch can outrun the version probe; a later read learns what the probe found. */
export async function settleClaudeAutoCompactFlag(
  session: Pick<ClaudeSession, 'autoCompactWindow' | 'cliFlag'>
): Promise<void> {
  const window = session.autoCompactWindow
  if (window?.flag === 'unknown' && session.cliFlag) {
    window.flag = await session.cliFlag(
      CLAUDE_AUTOCOMPACT_FLAG,
      CLAUDE_CACHED_FLAG_CHECK_BUDGET_MS,
      false
    )
  }
}

/** Claude reads the window only at launch without rewriting the user's own settings, so a running
 *  agent on another window is replaced before the chat's next message. */
export function claudeLaunchOptionRestart(
  sessions: ReadonlyMap<string, ClaudeSession>
): NonNullable<StructuredAgentSessionAdapter['requiresLaunchOptionRestart']> {
  return async ({ sessionId, fence, options, owesWork }) => {
    const session = sessions.get(sessionId)
    const window = session?.autoCompactWindow
    if (
      session?.fence !== fence ||
      !window ||
      window.environmentOverride ||
      options?.[AUTO_COMPACT_WINDOW_OPTION_ID] === undefined ||
      (chosenWindow(options) ?? window.configured ?? null) === window.launched
    ) {
      return false
    }
    if (window.flag === 'unknown') {
      window.flag =
        (await session.cliFlag?.(CLAUDE_AUTOCOMPACT_FLAG, CLAUDE_CLI_FLAG_PROBE_KILL_AFTER_MS)) ??
        'unknown'
    }
    if (window.flag !== 'supported' || (await owesWork())) {
      return false
    }
    const relay = keptClaudeAgentRelay(session.connection)
    // Ending a kept agent before its replay is durable would lose what it wrote meanwhile.
    const replay = relay ? await relay.launchOutgrown(true, owesWork) : undefined
    return replay === false || replay === 'pending' ? 'pending' : true
  }
}
