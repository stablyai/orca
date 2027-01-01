import { isAgentFullAccessBlocked } from '#shared/agent-launch/permissions/agent-full-access-policy'
import type {
  CanUseTool,
  ElicitationResult,
  OnElicitation,
  OnUserDialog,
  PermissionResult
} from '@anthropic-ai/claude-agent-sdk'
import {
  isClaudeElicitationReply,
  type ClaudePendingPrompt,
  type ClaudePromptRegistry,
  type ClaudePromptReply
} from './claude-prompt-registry'
import { claudeElicitationForm } from './claude-mcp-elicitation'
import type { ClaudeStructuredSessionEvent } from '../lifecycle/claude-structured-session-event'
import type { ClaudeStreamJsonConnectionHandlers } from '../../claude-stream-json-connection'
import type { ClaudeStructuredLaunch } from '../launch/claude-structured-launch-resolution'
import { claudeLaunchSkipsPermissions } from '../launch/claude-structured-spawn-options'
import {
  createClaudeFullAccessPolicy,
  type ClaudeFullAccessPolicy
} from './claude-full-access-policy'
import type { ReadOnlySessionMode } from '../../../bots/bot-look-around-policy'
import { claudeReadOnlyAskRefusal } from '../../claude-structured-read-only-options'
import { CLAUDE_AGENT_ENDED_ABORT } from '../../claude-agent-ended-abort'
import {
  candidateOwnContextSnapshotPath,
  candidateSessionAttachmentReadPath,
  claimedAttachmentRealPath,
  defaultClaudeAttachmentReadStore,
  ownContextSnapshotRealPath,
  type ClaudeAttachmentReadStore
} from './claude-attachment-read-access'

export type ClaudeLiveFullAccess = {
  /** The chat's latest pick (from its pick sequencer); Full access watches stdout from here on. */
  picked: (fullAccess: boolean) => void
}
import {
  claudePermissionPresentation,
  claudePermissionSubject
} from './claude-permission-presentation'

type ClaudePermissionCallbackDeps = {
  sessionId: string
  prompts: ClaudePromptRegistry
  emit: (event: ClaudeStructuredSessionEvent) => void
  /** Read once per request: whether this process's Full access applied where the request arrived. */
  fullAccessAt: (requestId: string) => boolean
  /** A read-only session has no chat to answer a prompt, so every request is refused at once. */
  readOnly?: ReadOnlySessionMode | null
  /** Lookup for per-session claimed attachment Reads; defaults to the installed store. */
  attachmentStore?: () => ClaudeAttachmentReadStore | null
}

/** Questions and plan approval need the user's answer, not a permission; Full access never answers them. */
const USER_ANSWERED_TOOLS = new Set(['AskUserQuestion', 'ExitPlanMode'])

/** A call auto mode could not check, or a tool whose card is the person's answer (the SDK forwards
 *  that flag, though its type omits it). */
function needsUserAnswer(toolName: string, options: Parameters<CanUseTool>[2]): boolean {
  return (
    USER_ANSWERED_TOOLS.has(toolName) ||
    options.autoModeUnchecked === true ||
    ('requiresUserInteraction' in options && options.requiresUserInteraction === true)
  )
}

/** Claude asks only because the file is outside the chat's folders: no rule, hook or policy wants a
 *  person. The SDK forwards the reason's type, though its type omits it. */
function asksOnlyForFolder(options: Parameters<CanUseTool>[2]): boolean {
  return (
    !options.matchedAskRule &&
    'decisionReasonType' in options &&
    options.decisionReasonType === 'workingDir'
  )
}

function denySafeResult(toolUseId: string | undefined): PermissionResult {
  return {
    behavior: 'deny',
    message: 'Orca could not decode this permission request.',
    ...(toolUseId ? { toolUseID: toolUseId } : {})
  }
}

function raceWithAbort<T>(
  promise: Promise<T>,
  signal: AbortSignal
): Promise<{ aborted: true } | { aborted: false; value: T }> {
  if (signal.aborted) {
    return Promise.resolve({ aborted: true })
  }
  return new Promise((resolve, reject) => {
    const onAbort = (): void => resolve({ aborted: true })
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(signal.aborted ? { aborted: true } : { aborted: false, value })
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort)
        if (signal.aborted) {
          resolve({ aborted: true })
        } else {
          reject(error)
        }
      }
    )
  })
}

const DECLINED: ElicitationResult = { action: 'decline' }

/** Shows the registered card and waits for its answer. Undefined when no card could be registered;
 *  null when the provider withdrew the request, which writes no response. */
function awaitClaudePromptAnswer<R extends ClaudePromptReply>(
  deps: Pick<ClaudePermissionCallbackDeps, 'sessionId' | 'prompts' | 'emit'>,
  signal: AbortSignal,
  register: (settle: (reply: R | null) => void) => ClaudePendingPrompt | null
): Promise<R | null | undefined> {
  return new Promise<R | null | undefined>((resolve) => {
    let cancel = (): void => {}
    const settle = (response: R | null): void => {
      signal.removeEventListener('abort', cancel)
      resolve(response)
    }
    const prompt = register(settle)
    if (!prompt) {
      resolve(undefined)
      return
    }
    cancel = (): void => {
      if (deps.prompts.forgetIfPending(prompt)) {
        deps.emit({
          type: 'prompt-cancelled',
          sessionId: deps.sessionId,
          promptKey: prompt.promptKey,
          ...(signal.reason === CLAUDE_AGENT_ENDED_ABORT ? { agentEnded: true } : {})
        })
        // Null tells the SDK to write no response to the cancelled request.
        settle(null)
      }
    }
    if (signal.aborted) {
      // Abort events are not replayed for listeners added after cancellation.
      cancel()
      return
    }
    signal.addEventListener('abort', cancel, { once: true })
    deps.emit({ type: 'prompt', sessionId: deps.sessionId, prompt })
  })
}

/** Malformed requests are denied; provider cancellation forgets the callback without replying. */
function buildClaudePermissionCallbacks(deps: ClaudePermissionCallbackDeps): {
  canUseTool: CanUseTool
  onUserDialog: OnUserDialog
  onElicitation: OnElicitation
} {
  const canUseTool: CanUseTool = (toolName, input, options) => {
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
    const promptPerson = (): Promise<PermissionResult | null> =>
      awaitClaudePromptAnswer<PermissionResult>(deps, options.signal, (settle) => {
        const subject = claudePermissionSubject(toolName, input)
        return deps.prompts.register({
          ...claudePermissionPresentation(options),
          ...(subject ? { subject } : {}),
          requestId: options.requestId,
          toolName,
          toolUseId: options.toolUseID,
          input,
          suggestions: options.suggestions ?? [],
          // A tool call's card never takes a form's answer.
          settle: (reply) =>
            settle(
              reply && isClaudeElicitationReply(reply) ? denySafeResult(options.toolUseID) : reply
            ),
          ...(options.agentID ? { agentId: options.agentID } : {})
        })
      }).then((reply) => (reply === undefined ? denySafeResult(options.toolUseID) : reply))
    if (!needsUserAnswer(toolName, options) && asksOnlyForFolder(options)) {
      const store = (deps.attachmentStore ?? defaultClaudeAttachmentReadStore)()
      const snapshotPath = candidateOwnContextSnapshotPath(toolName, input, deps.sessionId, store)
      const attachmentPath = candidateSessionAttachmentReadPath(toolName, input, store)
      if ((snapshotPath || attachmentPath) && store) {
        return raceWithAbort(
          attachmentPath
            ? claimedAttachmentRealPath(attachmentPath, deps.sessionId, store)
            : ownContextSnapshotRealPath(snapshotPath!, String(input.file_path)),
          options.signal
        ).then((outcome) => {
          if (outcome.aborted || options.signal.aborted) {
            return null
          }
          if (outcome.value) {
            return {
              behavior: 'allow',
              updatedInput: { ...input, file_path: outcome.value },
              ...echoed
            }
          }
          return promptPerson()
        })
      }
    }
    return promptPerson()
  }

  // No card can show the request, or no person can answer it: Claude hears the person declined.
  const onElicitation: OnElicitation = (request, options) => {
    const form = deps.readOnly ? null : claudeElicitationForm(request)
    if (!form) {
      return Promise.resolve(DECLINED)
    }
    return awaitClaudePromptAnswer<ElicitationResult>(deps, options.signal, (settle) =>
      deps.prompts.registerElicitation({
        requestId: options.requestId,
        serverName: request.serverName,
        form,
        // A form's card never takes a tool call's answer.
        settle: (reply) => settle(reply && !isClaudeElicitationReply(reply) ? DECLINED : reply)
      })
    ).then((reply) => (reply === undefined ? DECLINED : reply))
  }

  const onUserDialog: OnUserDialog = () => Promise.resolve({ behavior: 'cancelled' })

  return { canUseTool, onUserDialog, onElicitation }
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
    'canUseTool' | 'onUserDialog' | 'onElicitation' | 'onStdout' | 'onReattach'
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
    fullAccessAt: (requestId) => {
      const allowed = (policy ?? live)?.allows(requestId) ?? false
      return allowed && !isAgentFullAccessBlocked()
    }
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
