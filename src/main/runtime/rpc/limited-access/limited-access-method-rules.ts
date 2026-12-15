/** What a limited paired link may call. Only 'workspace' methods need a rule: every other permission
 * tier is refused outright and 'device-self' is always allowed. Methods with no rule are refused. */
import { isRecord } from '../../../../shared/agent-status/child-work/agent-status-child-work-value-guards'
import { LimitedAccessDenied, type LimitedAccessOwnership } from './limited-access-ownership'
import {
  LIMITED_ACCESS_FORBIDDEN_NAMESPACES,
  LIMITED_ACCESS_REVIEWED_REFUSALS
} from './limited-access-refusals'

export type LimitedAccessAdmit = (
  params: unknown,
  ownership: LimitedAccessOwnership
) => Promise<unknown>

export type LimitedAccessRule =
  /** Host facts needed to start work (projects, agents, platform). */
  | 'read'
  /** Touches only the caller's own connection, stream or handshake. */
  | 'connection'
  /** The handler itself refuses Dispatches another Run home started. */
  | 'federation'
  | 'forbidden'
  /** Creates, or acts on something it owns; may narrow params. Throws LimitedAccessDenied. */
  | { admit: LimitedAccessAdmit }

function fieldsOf(params: unknown): Record<string, unknown> {
  return isRecord(params) ? params : {}
}

function stringField(params: unknown, key: string): string | undefined {
  const value = fieldsOf(params)[key]
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function sessionIdOf(params: unknown): string | undefined {
  return stringField(params, 'sessionId') ?? stringField(fieldsOf(params).envelope, 'sessionId')
}

const ownsTerminal: LimitedAccessRule = {
  admit: async (params, ownership) => {
    await ownership.requireTerminal(stringField(params, 'terminal'))
    return params
  }
}

const ownsWorkspace: LimitedAccessRule = {
  admit: async (params, ownership) => {
    await ownership.requireWorkspace(stringField(params, 'worktree'))
    return params
  }
}

const ownsAgentSession: LimitedAccessRule = {
  admit: async (params, ownership) => {
    await ownership.requireAgentSession(sessionIdOf(params))
    return params
  }
}

// Setup scripts and hooks are the host's project configuration; a limited link never runs them.
const WORKTREE_CREATE_REFUSED_FIELDS = [
  'parentWorkspace',
  'parentWorktree',
  'envParentWorkspace',
  'cwdParentWorktree',
  'callerTerminalHandle',
  'orchestrationContext',
  'automationProvenanceRequest',
  'setupOnly'
] as const

const createsWorktree: LimitedAccessRule = {
  admit: async (params) => {
    const fields = fieldsOf(params)
    const refused = WORKTREE_CREATE_REFUSED_FIELDS.find((key) => fields[key] !== undefined)
    if (refused) {
      throw new LimitedAccessDenied(
        `This link has limited access: '${refused}' is not available to it when creating a workspace.`
      )
    }
    const { approvedSetupHash: _hash, approvedSetupHashes: _hashes, ...rest } = fields
    return {
      ...rest,
      setupDecision: 'skip',
      runHooks: false,
      ...(rest.crossStoreParent === undefined ? { noParent: true } : {})
    }
  }
}

const createsAgentSession: LimitedAccessRule = {
  admit: async (params, ownership) => {
    // The attach form names an account home path on this host; only the intent form is allowed.
    const worktree = stringField(params, 'worktree')
    if (!worktree) {
      throw new LimitedAccessDenied(
        'This link has limited access: start agent sessions by workspace, not by account home.'
      )
    }
    await ownership.requireWorkspace(worktree)
    return params
  }
}

const startsFederatedWorker: LimitedAccessRule = {
  admit: async (params, ownership) => {
    const fields = fieldsOf(params)
    const createsNew = fields.worktree === 'new-top-level'
    if (!createsNew) {
      await ownership.requireWorkspace(stringField(params, 'worktree'))
    }
    if (fields.terminal !== undefined) {
      await ownership.requireTerminal(stringField(params, 'terminal'))
    }
    if (!createsNew) {
      return params
    }
    if (
      fields.setupSource === 'explicit_request' &&
      fields.setup !== undefined &&
      fields.setup !== 'skip'
    ) {
      throw new LimitedAccessDenied(
        'This link has limited access and cannot run project setup scripts here; start the worker with --setup skip.'
      )
    }
    return { ...fields, setup: 'skip' }
  }
}

const forbidden = (names: readonly string[]): [string, LimitedAccessRule][] =>
  names.map((name) => [name, 'forbidden'])

/** Every method of a namespace with any allowed method is listed, so additions there need review. */
export const LIMITED_ACCESS_METHOD_RULES: ReadonlyMap<string, LimitedAccessRule> = new Map<
  string,
  LimitedAccessRule
>([
  ['status.get', 'read'],
  ['repo.list', 'read'],
  ['project.list', 'read'],
  ['project.readInlineIcons', 'read'],
  ['projectGroup.list', 'read'],
  ['host.platform', 'read'],
  ['host.wsl.isAvailable', 'read'],
  ['host.wsl.listDistros', 'read'],
  ['host.pwsh.isAvailable', 'read'],
  ['host.gitBash.isAvailable', 'read'],
  ['preflight.detectAgents', 'read'],
  ['agentSession.agents', 'read'],
  ['runtime.clientCapabilities.update', 'connection'],
  ['host.declareClient', 'connection'],
  ['terminal.ackOutput', 'connection'],
  ['terminal.unsubscribe', 'connection'],

  ['worktree.create', createsWorktree],
  ['worktree.show', ownsWorkspace],
  ['worktree.rm', ownsWorkspace],
  ['terminal.create', ownsWorkspace],
  ['terminal.list', ownsWorkspace],
  ['terminal.stop', ownsWorkspace],
  ['terminal.closeAll', ownsWorkspace],
  ['terminal.sleep', ownsWorkspace],

  ['terminal.show', ownsTerminal],
  ['terminal.resolveIdentity', ownsTerminal],
  ['terminal.read', ownsTerminal],
  ['terminal.inspectProcess', ownsTerminal],
  ['terminal.isRunningAgent', ownsTerminal],
  ['terminal.agentStatus', ownsTerminal],
  ['terminal.rename', ownsTerminal],
  ['terminal.setPaneTitle', ownsTerminal],
  ['terminal.clearBuffer', ownsTerminal],
  ['terminal.resetInputModes', ownsTerminal],
  ['terminal.send', ownsTerminal],
  ['terminal.wait', ownsTerminal],
  ['terminal.close', ownsTerminal],
  ['terminal.closeTab', ownsTerminal],
  ['terminal.subscribe', ownsTerminal],
  ['terminal.resizeForClient', ownsTerminal],
  ['terminal.setDisplayMode', ownsTerminal],
  ['terminal.getDisplayMode', ownsTerminal],
  ['terminal.restoreFit', ownsTerminal],
  ['terminal.updateViewport', ownsTerminal],

  ['agentSession.create', createsAgentSession],
  ['agentSession.send', ownsAgentSession],
  ['agentSession.cancel', ownsAgentSession],
  ['agentSession.history', ownsAgentSession],
  ['agentSession.subscribe', ownsAgentSession],
  ['agentSession.unsubscribe', ownsAgentSession],
  ['agentSession.close', ownsAgentSession],
  ['agentSession.respondToApproval', ownsAgentSession],
  ['agentSession.respondToQuestion', ownsAgentSession],
  ['agentSession.rename', ownsAgentSession],
  ['agentSession.currentRequests', ownsAgentSession],
  ['agentSession.item', ownsAgentSession],
  ['agentSession.conversationOutline', ownsAgentSession],
  ['agentSession.options', ownsAgentSession],
  ['agentSession.commands', ownsAgentSession],
  ['agentSession.earlierOperations', ownsAgentSession],
  ['agentSession.find', ownsAgentSession],
  ['agentSession.liveTextShown', ownsAgentSession],
  ['agentSession.mcpAppDocument', ownsAgentSession],
  ['agentSession.mcpAppCallTool', ownsAgentSession],
  ['agentSession.mcpAppSetModelContext', ownsAgentSession],
  ['agentSession.mcpAppReadResource', ownsAgentSession],

  ['orchestration.federationAttachStart', startsFederatedWorker],
  ['orchestration.federationPull', 'federation'],
  ['orchestration.federationAck', 'federation'],
  ['orchestration.federationImport', 'federation'],
  ['orchestration.federationFleetSnapshot', 'federation'],
  ['orchestration.federationRelease', 'federation'],
  ['orchestration.federationRetain', 'federation'],
  ['orchestration.federationShow', 'federation'],
  ['orchestration.federationRead', 'federation'],
  ['orchestration.federationReadOutput', 'federation'],
  ['orchestration.federationStop', 'federation'],

  ...forbidden(LIMITED_ACCESS_REVIEWED_REFUSALS)
])

export function limitedAccessRuleFor(methodName: string): LimitedAccessRule | undefined {
  const explicit = LIMITED_ACCESS_METHOD_RULES.get(methodName)
  if (explicit) {
    return explicit
  }
  const namespace = methodName.split('.')[0]
  return LIMITED_ACCESS_FORBIDDEN_NAMESPACES.includes(namespace) ? 'forbidden' : undefined
}
