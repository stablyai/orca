import {
  sessionHistoryBinaryNames,
  type StructuredAgentResumeInvocation,
  type StructuredAgentSessionHistory
} from '../../native-chat/conversation-adoption/structured-agent-cli-conversations'
import type { StructuredAgentRuntimeMetadata } from '../../runtime/agent-session/installation/structured-agent-runtime-registration-types'
import { STRUCTURED_AGENT_RUNTIME_METADATA } from '../../runtime/agent-session/installation/structured-agent-runtime-metadata'
import type { StructuredAgentId } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { agentArgTerminatorIndex } from '../../../shared/agent-session/options/launch/agent-session-option-agent-args'
import { ORCA_CLI_BASENAME } from '../../../shared/cli/orca-cli-invocations'
import { yieldToEventLoop } from '../../../shared/concurrency/event-loop-yield'
import { shellCommands } from './shell-command-splitting'
import { commandName, commandProgramIndex } from './shell-command-words'

export type ResumeInvocation = StructuredAgentResumeInvocation & {
  provider: StructuredAgentId
  history: StructuredAgentSessionHistory
  /** Command index within a compound shell line (0 for the first command or argv array). */
  commandIndex: number
  /** Launcher prefix words before the agent binary, used to detect cwd-changing wrappers. */
  launcherWords: readonly string[]
}

// Callers that cannot wait stop here. Only an unquoted wall of text nears it; a long quoted prompt is one step.
const MAX_SYNC_STEPS = 50_000
const PARSE_SLICE_MS = 8

/** A line too long to read at once may resume any session, from any folder. */
function possibleResume({
  definition,
  sessionHistory
}: StructuredAgentRuntimeMetadata): ResumeInvocation {
  return {
    target: null,
    provider: definition.agent,
    history: sessionHistory,
    commandIndex: 0,
    launcherWords: []
  }
}

/** For callers that cannot wait: a line past the step limit is reported as a possible resume. */
export function parseResumeInvocations(command: string | readonly string[]): ResumeInvocation[] {
  const steps = resumeInvocationSteps(command)
  for (let count = 0; count < MAX_SYNC_STEPS; count += 1) {
    const step = steps.next()
    if (step.done) {
      return step.value
    }
  }
  return STRUCTURED_AGENT_RUNTIME_METADATA.map(possibleResume)
}

/** Reads a line of any length, in slices that leave the event loop free. */
export async function readResumeInvocations(
  command: string | readonly string[]
): Promise<ResumeInvocation[]> {
  const steps = resumeInvocationSteps(command)
  let sliceStart = performance.now()
  for (;;) {
    const step = steps.next()
    if (step.done) {
      return step.value
    }
    if (performance.now() - sliceStart >= PARSE_SLICE_MS) {
      await yieldToEventLoop()
      sliceStart = performance.now()
    }
  }
}

function* resumeInvocationSteps(
  command: string | readonly string[]
): Generator<void, ResumeInvocation[]> {
  const commands =
    typeof command === 'string'
      ? shellCommands(command)
      : [{ words: command, index: 0, nesting: undefined }]
  // One binary can run the chats of several agents; a resume of it is checked against each.
  const binaries = new Map<string, StructuredAgentRuntimeMetadata[]>()
  for (const registration of STRUCTURED_AGENT_RUNTIME_METADATA) {
    for (const name of sessionHistoryBinaryNames(registration.sessionHistory)) {
      binaries.set(name, [...(binaries.get(name) ?? []), registration])
    }
  }
  // Match programs only; agent names in arguments and prompts cannot resume sessions.
  const invocations: ResumeInvocation[] = []
  for (const parsed of commands) {
    yield
    if (!parsed || parsed.nesting === 'text') {
      continue
    }
    const { words, index: commandIndex, nesting } = parsed
    const program = commandProgramIndex(words, process.platform === 'win32')
    if (program < 0) {
      continue
    }
    const binary = commandName(words[program] ?? '')
    const teams = words[program + 1] === 'claude-teams' && ORCA_CLI_BASENAME.test(binary)
    const args = words.slice(program + (teams ? 2 : 1))
    const launcherWords = words.slice(0, program)
    for (const registration of binaries.get(teams ? 'claude' : binary) ?? []) {
      const history = registration.sessionHistory
      const readResume = (words: readonly string[]) =>
        history.parseResumeArgs(
          history.parseResumeAfterTerminator
            ? words
            : words.slice(0, agentArgTerminatorIndex(registration.definition.agent, words))
        )
      const invocation = readResume(args)
      // Prose quotes a bare `$(claude --continue)` or `$(cd /r && claude -c)`; matching every chat of
      // the agent would refuse it. A later command with words after its resume flag is a real one.
      const quotedInProse =
        nesting === 'substitution' ||
        (nesting === 'substitution-end' && !readResume([...args.slice(0, -1), `${args.at(-1)})`]))
      if (invocation && (invocation.target !== null || !quotedInProse)) {
        invocations.push({
          ...invocation,
          provider: registration.definition.agent,
          history,
          commandIndex,
          launcherWords
        })
      }
    }
  }
  return invocations
}
