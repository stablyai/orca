import type {
  HookCommandConfig,
  HookDefinition
} from '../../agent-hooks/installation/configuration/hook-config-schema'
import {
  claudeKnowsHookEvent,
  claudeKnowsStatusLine,
  claudeRunsAsyncStatusHooks,
  claudeVersionReaches,
  parseClaudeCliVersion
} from '../cli-capabilities/claude-hook-event-versions'

export const CLAUDE_EVENTS = [
  // SessionStart creates sidebar rows for resumed or idle sessions before the first prompt.
  {
    eventName: 'SessionStart',
    definition: { hooks: [{ type: 'command', command: '' }] }
  },
  {
    eventName: 'UserPromptSubmit',
    definition: { hooks: [{ type: 'command', command: '' }] }
  },
  {
    eventName: 'Stop',
    definition: { hooks: [{ type: 'command', command: '' }] }
  },
  // OpenClaude emits StopFailure instead of Stop after API or model errors.
  {
    eventName: 'StopFailure',
    definition: { hooks: [{ type: 'command', command: '' }] }
  },
  // Child lifecycles track background work; TeammateIdle parks teammates whose rosters stay running.
  {
    eventName: 'SubagentStart',
    definition: { hooks: [{ type: 'command', command: '' }] }
  },
  {
    eventName: 'SubagentStop',
    definition: { hooks: [{ type: 'command', command: '' }] }
  },
  {
    eventName: 'TeammateIdle',
    definition: { hooks: [{ type: 'command', command: '' }] }
  },
  {
    eventName: 'PreToolUse',
    definition: { matcher: '*', hooks: [{ type: 'command', command: '' }] }
  },
  {
    eventName: 'PostToolUse',
    definition: { matcher: '*', hooks: [{ type: 'command', command: '' }] }
  },
  {
    eventName: 'PostToolUseFailure',
    definition: { matcher: '*', hooks: [{ type: 'command', command: '' }] }
  },
  {
    eventName: 'PermissionRequest',
    definition: { matcher: '*', hooks: [{ type: 'command', command: '' }] }
  },
  // Manual /compact may omit Stop; PostCompact clears the pane after completion.
  // PreCompact can fire on abort, so treating it as working would leave the pane stuck.
  {
    eventName: 'PostCompact',
    definition: { hooks: [{ type: 'command', command: '' }] }
  }
] as const

const CLAUDE_SESSION_END_EVENT = {
  eventName: 'SessionEnd',
  // Gate SessionEnd on measured delivery in 2.1.261, despite schema support since 1.0.85.
  installFrom: '2.1.261',
  definition: { hooks: [{ type: 'command', command: '' }] }
} as const

// MCP elicitation dialogs block on the person (#25020); matcher is the MCP server name.
const CLAUDE_ELICITATION_EVENTS = [
  {
    eventName: 'Elicitation',
    definition: { matcher: '*', hooks: [{ type: 'command', command: '' }] }
  },
  {
    eventName: 'ElicitationResult',
    definition: { matcher: '*', hooks: [{ type: 'command', command: '' }] }
  }
] as const

// A batch end releases a permission wait Claude denied itself, which fires no Post* hook.
const CLAUDE_POST_TOOL_BATCH_EVENT = {
  eventName: 'PostToolBatch',
  definition: { hooks: [{ type: 'command', command: '' }] }
} as const

export const CLAUDE_MANAGED_EVENTS = [
  ...CLAUDE_EVENTS,
  ...CLAUDE_ELICITATION_EVENTS,
  CLAUDE_SESSION_END_EVENT,
  CLAUDE_POST_TOOL_BATCH_EVENT
] as const

export type ManagedHookEvent = {
  eventName: string
  definition: Omit<HookDefinition, 'hooks'>
}

export type ClaudeManagedHookPlan = {
  install: readonly ManagedHookEvent[]
  /** Retire only Orca entries, preserving user hooks. */
  retire: readonly ManagedHookEvent[]
  /** Retire removes only Orca's entry; leave preserves the entire slot. */
  statusLine: 'install' | 'retire' | 'leave'
  /** Events whose `async` the plan owns (true: Claude runs it without waiting; it only notifies Orca). */
  asyncByEvent?: Readonly<Record<string, boolean>>
}

export function getClaudeManagedHookPlan(
  claudeVersion: string | null | undefined
): ClaudeManagedHookPlan {
  const install = CLAUDE_MANAGED_EVENTS.filter(
    (event) =>
      claudeKnowsHookEvent(claudeVersion, event.eventName) &&
      (!('installFrom' in event) || claudeVersionReaches(claudeVersion, event.installFrom))
  )
  const versionKnown = parseClaudeCliVersion(claudeVersion) !== null
  // A failed version probe must not retire entries installed using a known version.
  const retire = versionKnown
    ? CLAUDE_MANAGED_EVENTS.filter((event) => !install.includes(event))
    : []
  const runsAsync = claudeRunsAsyncStatusHooks(claudeVersion)
  return {
    install,
    retire,
    statusLine: claudeKnowsStatusLine(claudeVersion) ? 'install' : 'retire',
    // Claude holds the next model request for a blocking hook; an unknown version keeps any installed async choice.
    ...(versionKnown
      ? {
          asyncByEvent: {
            UserPromptSubmit: runsAsync,
            ...(runsAsync
              ? { PostToolUse: true, PostToolUseFailure: true, PostToolBatch: true }
              : {})
          }
        }
      : {})
  }
}

// OpenClaude statusline data would be misattributed to Claude; leave its slot alone.
export const OPENCLAUDE_MANAGED_HOOK_PLAN: ClaudeManagedHookPlan = {
  install: CLAUDE_EVENTS,
  retire: [CLAUDE_SESSION_END_EVENT, CLAUDE_POST_TOOL_BATCH_EVENT],
  statusLine: 'leave'
}

/** A plan-owned `async` replaces any earlier value. Every other event keeps the installed one: it may be a user's choice,
 *  so tool result hooks stay async after a downgrade. */
export function withPlannedAsync(
  plan: ClaudeManagedHookPlan,
  eventName: string,
  hook: HookCommandConfig,
  keepPrevious: (hook: HookCommandConfig) => HookCommandConfig
): HookCommandConfig {
  const planned = plan.asyncByEvent?.[eventName]
  if (planned === undefined) {
    return keepPrevious(hook)
  }
  const { async: _async, ...rest } = hook
  return planned ? { ...rest, async: true } : rest
}
