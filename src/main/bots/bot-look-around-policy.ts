// What a look-around run may do: read. Enforced where tools are called and where Orca's own
// commands are answered, never by asking the model. Anything not listed is refused.
import type { ConnectorActionArgs } from '../../shared/connector-action-contract'
import {
  chainParts,
  characterRefusal,
  type LookAroundShell,
  trimBlanks,
  unwrapShell
} from './bot-look-around-shell-syntax'
import { lookAroundPartRefusal, notARead, SELECTOR_FLAG } from './bot-look-around-command-rules'

export type { LookAroundShell } from './bot-look-around-shell-syntax'

export const LOOK_AROUND_REFUSAL =
  'Looking around can only read. Suggest this as a next step instead.'

/** How a read-only session is held: a look reads through the allow-list below; a reply-only run
 *  (a tidy-up, whose inputs are all in its prompt) gets no tools, hooks or Orca commands at all. */
export type ReadOnlySessionMode = 'look-around' | 'reply-only'

/** A reply-only run needs no tools at all, so every agent runs it tool-free: launches that can't
 *  turn tools off refuse every request and are stopped at their first tool call. */
export function toolFreeSession(mode: ReadOnlySessionMode | null): boolean {
  return mode === 'reply-only'
}

export const REPLY_ONLY_REFUSAL = 'A tidy-up only replies: everything it needs is in its prompt.'

/** Why a shell command is not reads the run may make, or null when it is: each part of a chain is
 *  held to the same rules, and one refused part refuses the whole command. */
export function lookAroundCommandRefusal(
  command: string,
  shell: LookAroundShell = 'bash'
): string | null {
  const unwrapped = shell === 'bash' ? unwrapShell(command) : trimBlanks(command)
  const characters = characterRefusal(unwrapped)
  if (characters !== null) {
    return characters
  }
  const parts = chainParts(unwrapped)
  for (const part of parts) {
    const refusal = lookAroundPartRefusal(part, shell)
    if (refusal !== null) {
      const selector = SELECTOR_FLAG.exec(part)?.[0]
      if (selector) {
        // Named by the flag alone: no refusal may echo the part, or the word a shell check quotes.
        return notARead(`"${selector}" makes this more than a read of this Orca`)
      }
      return parts.length > 1 ? `${refusal} Refused part: ${part || '(empty)'}` : refusal
    }
  }
  return null
}

/** Whether a shell command is reads the run may make. */
export function lookAroundCommandAllowed(
  command: string,
  shell: LookAroundShell = 'bash'
): boolean {
  return lookAroundCommandRefusal(command, shell) === null
}

/** Claude tools that only read, or only look up other tools. */
const READ_TOOLS: ReadonlySet<string> = new Set([
  'Read',
  'Grep',
  'Glob',
  'LS',
  'TodoWrite',
  'ToolSearch'
])

/** Claude's shell tools; PowerShell is Claude Code's shell on Windows. */
const SHELL_TOOLS: ReadonlyMap<string, LookAroundShell> = new Map([
  ['Bash', 'bash'],
  ['PowerShell', 'powershell']
])

export type LookAroundToolDecision = { decision: 'allow' } | { decision: 'deny'; reason: string }

/** The shells a Codex command may run in here: on Windows that is PowerShell, or Bash under WSL
 *  or Git Bash, so a command must pass both. */
export function codexCommandShells(
  platform: NodeJS.Platform = process.platform
): readonly LookAroundShell[] {
  return platform === 'win32' ? ['powershell', 'bash'] : ['bash']
}

/** The one answer to a shell command, for Claude's shell tools and Codex's approvals alike: it
 *  must be reads in every shell it may run in. */
export function lookAroundShellDecision(
  command: unknown,
  shells: readonly LookAroundShell[]
): LookAroundToolDecision {
  for (const shell of shells) {
    const refusal =
      typeof command === 'string'
        ? lookAroundCommandRefusal(command, shell)
        : notARead('the command is missing')
    if (refusal !== null) {
      return { decision: 'deny', reason: refusal }
    }
  }
  return { decision: 'allow' }
}

/** Claude's PreToolUse answer: an explicit allow, so a read never waits on a prompt nobody sees;
 *  a refusal names what was refused, so the model doesn't retry variants of it. */
export function lookAroundToolDecision(toolName: string, input: unknown): LookAroundToolDecision {
  if (READ_TOOLS.has(toolName)) {
    return { decision: 'allow' }
  }
  const shell = SHELL_TOOLS.get(toolName)
  if (shell && typeof input === 'object' && input !== null && 'command' in input) {
    return lookAroundShellDecision(input.command, [shell])
  }
  // MCP tools, writes, web fetches, subagents and anything new.
  return {
    decision: 'deny',
    reason: `Looking around can only read: the ${toolName} tool isn't allowed. Reads run through Read, Grep, Glob, Bash or PowerShell; suggest anything else as a next step instead.`
  }
}

/** A second guard for Claude: tools the CLI never offers this run. */
export const LOOK_AROUND_DISALLOWED_TOOLS = [
  'Write',
  'Edit',
  'MultiEdit',
  'NotebookEdit',
  'WebFetch',
  'WebSearch',
  'Task',
  'Agent'
] as const

/** connector.act from a look-around run: only reads, never joining a channel or downloading a file. */
export function lookAroundConnectorVerbAllowed(verb: string, args: ConnectorActionArgs): boolean {
  if (verb === 'check') {
    return args.join !== true
  }
  if (verb === 'read') {
    return args.download === undefined
  }
  return verb === 'find' || verb === 'capabilities' || verb === 'places'
}

/** Orchestration methods a look-around run may call: the ones that only read. */
const READ_ORCHESTRATION_METHODS: ReadonlySet<string> = new Set([
  'orchestration.runList',
  'orchestration.runShow',
  'orchestration.runCurrent',
  'orchestration.taskList',
  'orchestration.workerList',
  'orchestration.workerShow',
  'orchestration.dispatchShow',
  'orchestration.brief',
  'orchestration.gateList',
  'orchestration.callerShow',
  'orchestration.sessionAddress',
  'orchestration.partyLocation',
  'orchestration.check'
])

export function lookAroundOrchestrationAllowed(method: string): boolean {
  return READ_ORCHESTRATION_METHODS.has(method)
}
