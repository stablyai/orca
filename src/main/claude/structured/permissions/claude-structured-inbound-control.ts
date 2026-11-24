import type { CanUseTool, OnUserDialog, PermissionResult } from '@anthropic-ai/claude-agent-sdk'
import type { ClaudePromptRegistry } from './claude-prompt-registry'
import type { ClaudeStructuredSessionEvent } from '../lifecycle/claude-structured-session-event'
import type { ClaudeStreamJsonConnectionHandlers } from '../../claude-stream-json-connection'
import type { ClaudeStructuredLaunch } from '../launch/claude-structured-launch-resolution'
import type { ClaudeInitProof } from '../startup/claude-structured-init-proof'
import { claudeLaunchSkipsPermissions } from '../launch/claude-structured-spawn-options'
import {
  createClaudeFullAccessPolicy,
  type ClaudeFullAccessPolicy
} from './claude-full-access-policy'
import type { ReadOnlySessionMode } from '../../../bots/bot-look-around-policy'
import { claudeReadOnlyAskRefusal } from '../../claude-structured-read-only-options'
import { CLAUDE_AGENT_ENDED_ABORT } from '../../claude-agent-ended-abort'

export type ClaudeLiveFullAccess = {
  /** The chat's latest pick (from its pick sequencer); Full access watches stdout from here on. */
  picked: (fullAccess: boolean) => void
}
import {
  claudePermissionPresentation,
  claudePermissionSubject
} from './claude-permission-presentation'

export type ClaudePermissionCallbackDeps = {
  sessionId: string
  prompts: ClaudePromptRegistry
  emit: (event: ClaudeStructuredSessionEvent) => void
  /** Read once per request: whether this process's Full access applied where the request arrived. */
  fullAccessAt: (requestId: string) => boolean
  /** A read-only session has no chat to answer a prompt, so every request is refused at once. */
  readOnly?: ReadOnlySessionMode | null
  /** Which session this process must prove it runs; no request is allowed or asked before that proof.
   *  Absent: the caller already proves the session another way, so requests go straight through. */
  initProof?: Pick<ClaudeInitProof, 'proven' | 'promise'>
}

/** Questions and plan approval need the user's answer, not a permission; Full access never answers them. */
const USER_ANSWERED_TOOLS = new Set(['AskUserQuestion', 'ExitPlanMode'])

/** The SDK forwards the CLI's flag for tools whose card is the person's answer, though its type omits it. */
function needsUserAnswer(toolName: string, options: Parameters<CanUseTool>[2]): boolean {
  return (
    USER_ANSWERED_TOOLS.has(toolName) ||
    ('requiresUserInteraction' in options && options.requiresUserInteraction === true)
  )
}

function denyResult(message: string, toolUseId: string | undefined): PermissionResult {
  return {
    behavior: 'deny',
    message,
    ...(toolUseId ? { toolUseID: toolUseId } : {})
  }
}

/** The SDK answers requests from its reader while identity frames queue behind Orca's consumer, so a request
 *  can outrun the proof ahead of it on the wire. It waits for that proof; a refusal or a failed child denies it. */
function waitForClaudeSessionProof(
  promise: Promise<unknown>,
  options: Parameters<CanUseTool>[2],
  answer: () => PermissionResult | Promise<PermissionResult | null>
): Promise<PermissionResult | null> {
  return promise.then(
    // A request cancelled while it waited is never answered or asked.
    () => (options.signal.aborted ? null : answer()),
    () =>
      options.signal.aborted
        ? null
        : denyResult(
            'Orca could not confirm which Claude session made this request.',
            options.toolUseID
          )
  )
}

/** Malformed requests are denied; provider cancellation forgets the callback without replying. */
export function buildClaudePermissionCallbacks(deps: ClaudePermissionCallbackDeps): {
  canUseTool: CanUseTool
  onUserDialog: OnUserDialog
} {
  const answer: CanUseTool = (toolName, input, options) => {
    const fullAccess = deps.fullAccessAt(options.requestId)
    const echoed = options.toolUseID ? { toolUseID: options.toolUseID } : {}
    if (deps.readOnly) {
      return Promise.resolve({
        behavior: 'deny',
        message: claudeReadOnlyAskRefusal(deps.readOnly),
        ...echoed
      })
    }
    // Full access approves Claude's own asks too (ask rules, ask-answering hooks, built-in safety checks).
    if (fullAccess && toolName && !needsUserAnswer(toolName, options)) {
      return Promise.resolve({ behavior: 'allow', updatedInput: input, ...echoed })
    }
    return new Promise<PermissionResult | null>((resolve) => {
      let cancel = (): void => {}
      const settle = (response: PermissionResult | null): void => {
        options.signal.removeEventListener('abort', cancel)
        resolve(response)
      }
      const subject = claudePermissionSubject(toolName, input)
      const prompt = deps.prompts.register({
        ...claudePermissionPresentation(options),
        ...(subject ? { subject } : {}),
        requestId: options.requestId,
        toolName,
        toolUseId: options.toolUseID,
        input,
        suggestions: options.suggestions ?? [],
        settle,
        ...(options.agentID ? { agentId: options.agentID } : {})
      })
      if (!prompt) {
        settle(denyResult('Orca could not decode this permission request.', options.toolUseID))
        return
      }
      cancel = (): void => {
        if (deps.prompts.forgetIfPending(prompt)) {
          deps.emit({
            type: 'prompt-cancelled',
            sessionId: deps.sessionId,
            promptKey: prompt.promptKey,
            ...(options.signal.reason === CLAUDE_AGENT_ENDED_ABORT ? { agentEnded: true } : {})
          })
          // Null tells the SDK to write no response to the cancelled request.
          settle(null)
        }
      }
      if (options.signal.aborted) {
        // Abort events are not replayed for listeners added after cancellation.
        cancel()
        return
      }
      options.signal.addEventListener('abort', cancel, { once: true })
      deps.emit({ type: 'prompt', sessionId: deps.sessionId, prompt })
    })
  }

  const canUseTool: CanUseTool = (toolName, input, options) =>
    deps.initProof
      ? deps.initProof.proven()
        ? answer(toolName, input, options)
        : waitForClaudeSessionProof(deps.initProof.promise, options, () =>
            answer(toolName, input, options)
          )
      : answer(toolName, input, options)

  const onUserDialog: OnUserDialog = () => Promise.resolve({ behavior: 'cancelled' })

  return { canUseTool, onUserDialog }
}

type ClaudeExitHandler = NonNullable<ClaudeStreamJsonConnectionHandlers['onExit']>

/** One process's permission handlers. Only Orca's Full access launch grants auto-allow; Own settings
 *  never does, whatever Claude reports, and no other process's launch or reports carry over. */
export function claudeLaunchPermissions(
  deps: Omit<ClaudePermissionCallbackDeps, 'fullAccessAt' | 'readOnly'>,
  launch: Pick<ClaudeStructuredLaunch, 'options' | 'providerSessionId' | 'readOnly'>,
  bypassRefused?: () => boolean
): {
  handlers: Pick<
    ClaudeStreamJsonConnectionHandlers,
    'canUseTool' | 'onUserDialog' | 'onStdout' | 'onReattach'
  >
  /** Claude's mode in wire order; null without Full access, whose launches read no stdout. */
  orderedMode: (() => string | null | undefined) | null
  /** Wraps the connection's exit handler: this process's permission state ends first. */
  closeThen: (onExit: ClaudeExitHandler) => ClaudeExitHandler
  /** A kept agent launched without Full access takes a Full access pick live. */
  liveFullAccess: ClaudeLiveFullAccess
} {
  const policy = claudeLaunchSkipsPermissions(launch.options)
    ? createClaudeFullAccessPolicy(launch.providerSessionId, false, bypassRefused)
    : null
  let kept = false
  let live: ClaudeFullAccessPolicy | null = null
  const callbacks = buildClaudePermissionCallbacks({
    ...deps,
    readOnly: launch.readOnly,
    fullAccessAt: (requestId) => (policy ?? live)?.allows(requestId) ?? false
  })
  return {
    handlers: {
      ...callbacks,
      ...(policy
        ? { onStdout: policy.observe, onReattach: policy.reattached }
        : {
            // Only a kept agent can take Full access live; it reads stdout once a pick asks.
            onReattach: () => {
              kept = true
              return (chunk) => live?.observe(chunk)
            }
          })
    },
    orderedMode: policy ? policy.mode : null,
    closeThen: (onExit) => (error, exit) => {
      policy?.close()
      live?.close()
      onExit(error, exit)
    },
    liveFullAccess: {
      picked: (fullAccess) => {
        if (fullAccess && !policy && kept) {
          live ??= createClaudeFullAccessPolicy(launch.providerSessionId, true, bypassRefused)
        }
        ;(policy ?? live)?.picked(fullAccess)
      }
    }
  }
}
