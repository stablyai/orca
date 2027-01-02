import { randomUUID } from 'node:crypto'
import {
  readInjectedAgentSessionCallerToken,
  readInjectedAgentSessionId
} from '../../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { readOrchestrationCompatibilityEvidence } from '../../../shared/orchestration/orchestration-compatibility-evidence'
import {
  BOT_ITEM_READ_METHOD_NAMES,
  BOT_ITEM_WRITE_METHOD_NAMES
} from '../../../shared/bots/items/bot-items'
import { memberMayNotRun } from '#shared/bots/sharing/member-refused-commands'
import { CONNECTOR_POST_METHOD_NAMES } from '../../../shared/connectors/connector-action-metadata'
import type { RuntimeOrchestrationEnvelope } from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'

export function createOrchestrationCompatibilityEnvelope(
  env: NodeJS.ProcessEnv
): RuntimeOrchestrationEnvelope {
  const evidence = readOrchestrationCompatibilityEvidence(env)
  // Only local environment session ids can identify a session on this host.
  const agentSessionId = readInjectedAgentSessionId(env)
  const sessionCallerToken = agentSessionId ? readInjectedAgentSessionCallerToken(env) : undefined
  return {
    compatibilityInvocationId: randomUUID(),
    orchestrationCompatibilityEvidence: agentSessionId
      ? { ...evidence, agentSessionId, ...(sessionCallerToken ? { sessionCallerToken } : {}) }
      : evidence
  }
}

/** The chat a launch or browser command came from, so the host can show its agent or page there.
 *  Only a same-host session can be named: host-stamped (WSL) environments send nothing. */
export function createChatCallerEvidence(
  env: NodeJS.ProcessEnv
): RuntimeOrchestrationEnvelope['orchestrationCompatibilityEvidence'] {
  const agentSessionId = readInjectedAgentSessionId(env)
  if (!agentSessionId || readOrchestrationCompatibilityEvidence(env)?.host) {
    return undefined
  }
  return { agentSessionId }
}

/** Methods whose calling agent session the host reads: a launch, which it records in the caller's
 *  chat (older hosts ignore the evidence), a send, which must not start a stopped WSL distro for an
 *  agent, a bot's worker asking for its GitHub sign-in, the list of a bot's connectors, which says
 *  more in its owner's turn, and automation, item and connector post writes, which act for that
 *  session. */
const SESSION_EVIDENCE_METHODS: ReadonlySet<string> = new Set([
  'agent.launch',
  'agent.launchReplay',
  'agent.send',
  'automation.create',
  'automation.update',
  'bots.connectors',
  'bots.github.signIn',
  'bots.wishes.ask',
  ...BOT_ITEM_WRITE_METHOD_NAMES,
  ...CONNECTOR_POST_METHOD_NAMES
])

const NAMES_ANY_CALLER: ReadonlySet<string> = new Set([
  'automation.runNow',
  'folderWorkspace.delete',
  'projectHostSetup.clone',
  'projectHostSetup.setupExistingFolder',
  'repo.add',
  'terminal.create',
  'terminal.split',
  'worktree.create',
  'worktree.rm',
  'bots.update',
  'settings.update'
])

const NAMES_CHAT_OR_TERMINAL: ReadonlySet<string> = new Set([
  'automation.cancelRun',
  'automation.create',
  'automation.delete',
  'automation.rerun',
  'automation.update',
  ...BOT_ITEM_READ_METHOD_NAMES
])

function namesChatCaller(method: string): boolean {
  return SESSION_EVIDENCE_METHODS.has(method) || method.startsWith('browser.')
}

function namesDesktopBridgeCaller(method: string): boolean {
  return (
    method.startsWith('browser.') ||
    method === 'agent.launch' ||
    method === 'agent.launchReplay' ||
    method === 'bots.googleSetup.write'
  )
}

/** The caller evidence one request carries, read from this process's environment once. */
export class OrchestrationRequestEvidence {
  private readonly orchestration: RuntimeOrchestrationEnvelope
  // Never send the local process-bound caller token off-host or on non-orchestration calls.
  private readonly remoteMutation: RuntimeOrchestrationEnvelope
  // A chat's session id means nothing on another server, so reads there go like a shell's.
  private readonly remoteRead: RuntimeOrchestrationEnvelope
  private readonly chatCaller: RuntimeOrchestrationEnvelope['orchestrationCompatibilityEvidence']
  private readonly bridgeCaller: RuntimeOrchestrationEnvelope['orchestrationCompatibilityEvidence']

  private readonly linearCaller: RuntimeOrchestrationEnvelope['orchestrationCompatibilityEvidence']

  constructor(env: NodeJS.ProcessEnv) {
    this.orchestration = createOrchestrationCompatibilityEnvelope(env)
    const { sessionCallerToken: _callerToken, ...withoutCallerToken } =
      this.orchestration.orchestrationCompatibilityEvidence ?? {}
    this.remoteMutation = {
      ...this.orchestration,
      orchestrationCompatibilityEvidence:
        Object.keys(withoutCallerToken).length > 0 ? withoutCallerToken : undefined
    }
    const { agentSessionId: _session, ...shell } = withoutCallerToken
    this.remoteRead = {
      ...this.orchestration,
      orchestrationCompatibilityEvidence: Object.keys(shell).length > 0 ? shell : undefined
    }
    this.chatCaller = createChatCallerEvidence(env)
    // Only same-host terminals carry routing identity; host-stamped (WSL) shells belong to another host.
    const terminalHandle = shell.host ? undefined : shell.terminalHandle
    this.bridgeCaller =
      this.chatCaller || terminalHandle
        ? { ...this.chatCaller, ...(terminalHandle ? { terminalHandle } : {}) }
        : undefined
    const { paneKey } = shell.host ? {} : shell
    this.linearCaller =
      this.bridgeCaller || paneKey
        ? { ...this.bridgeCaller, ...(paneKey ? { paneKey } : {}) }
        : undefined
  }

  envelopeFor(
    method: string,
    request: { remote: boolean; mutation: boolean; requestId: string | undefined }
  ): RuntimeOrchestrationEnvelope {
    if (method.startsWith('orchestration.')) {
      const base = request.remote
        ? request.mutation
          ? this.remoteMutation
          : this.remoteRead
        : this.orchestration
      return {
        ...base,
        compatibilityInvocationId: request.requestId ?? base.compatibilityInvocationId
      }
    }
    // A worker's own terminal or chat names itself, so the terminal it creates closes with it, and
    // so what only the owner may change is never taken for a call from the owner's shell.
    if (NAMES_ANY_CALLER.has(method) && !request.remote) {
      return {
        orchestrationCompatibilityEvidence: this.remoteMutation.orchestrationCompatibilityEvidence
      }
    }
    // An item read names its chat, or its worker's terminal, so it reaches only what that caller may;
    // a saved automation, so it is kept for whom that caller works.
    if (NAMES_CHAT_OR_TERMINAL.has(method) && !request.remote) {
      const evidence = { ...this.remoteRead.orchestrationCompatibilityEvidence, ...this.chatCaller }
      return Object.keys(evidence).length > 0
        ? { orchestrationCompatibilityEvidence: evidence }
        : {}
    }
    // For whose name it uses: its chat, or its worker's terminal on this computer.
    if (method.startsWith('linear.') && !request.remote && this.linearCaller) {
      return { orchestrationCompatibilityEvidence: this.linearCaller }
    }
    // Closing a bot's chats is the owner's; a terminal names itself so the host can tell whose it is.
    if (method === 'bots.chats.close' && !request.remote) {
      return {
        orchestrationCompatibilityEvidence: this.remoteRead.orchestrationCompatibilityEvidence
      }
    }
    if (namesDesktopBridgeCaller(method) && !request.remote && this.bridgeCaller) {
      return { orchestrationCompatibilityEvidence: this.bridgeCaller }
    }
    if (request.remote || !this.chatCaller) {
      return {}
    }
    return namesChatCaller(method)
      ? { orchestrationCompatibilityEvidence: this.chatCaller }
      : memberMayNotRun(method)
        ? { memberCheckChat: this.chatCaller.agentSessionId }
        : {}
  }
}
