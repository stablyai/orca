import type { StructuredLaunchRequest } from './structured-agent-account-route'
// Build agent launch resolvers with production composition over test doubles so tests exercise the shared path.

import type { ReadOnlySessionMode } from '../../../bots/bot-look-around-policy'
import type { AgentSessionRecordStore } from '../records/agent-session-record-store'
import { agentSessionRefusalError } from '#shared/agent-session/failures/agent-session-wire-refusals'
import type { AgentSessionJournalIdentity } from '#shared/agent-session/journal/agent-session-journal-identity'
import type { AgentChatPermissionChoice } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import type { AcpLaunchSpec } from '../../../acp/launch/acp-launch-contract'
import { acpStructuredAgentDefinition } from '../../../acp/session/acp-structured-agent-definitions'
import {
  acpStructuredLaunchPart,
  type AcpStructuredLaunchPartDeps
} from '../../../acp/launch/acp-structured-launch-resolution'
import { CLAUDE_STRUCTURED_AGENT } from '../../../claude/structured/claude-structured-agent-definition'
import type { ClaudeEnvDeps } from '../../../claude/structured/launch/claude-structured-child-env'
import {
  claudeStructuredLaunchPart,
  type ClaudeStructuredLaunchPartDeps
} from '../../../claude/structured/launch/claude-structured-launch-resolution'
import { CODEX_STRUCTURED_AGENT } from '../../../codex/structured/launch/codex-structured-agent-definition'
import {
  codexStructuredLaunchPart,
  type CodexStructuredLaunchPartDeps
} from '../../../codex/structured/launch/codex-structured-launch-resolution'
import type { PrepareNativeChatVisuals } from '../../../native-chat/conversation-files/native-chat-visuals-delivery'
import type { StructuredAgentCommandSettings } from '../../../native-chat/agent-launch/structured-agent-command-resolution'
import { PI_RPC_AGENT } from '../../../pi/rpc-agent-definition'
import {
  piRpcLaunchPart,
  type PiRpcLaunchPartDeps
} from '../../../pi/rpc/launch/rpc-launch-resolution'
import type { StructuredAgentDefinition } from '../../../native-chat/agent-session-wire/providers/structured-agent-definition'
import {
  composeStructuredLaunch,
  composeStructuredLaunchRead,
  type StructuredAgentLaunchPartResolver,
  type StructuredAgentLaunchSources
} from './structured-agent-launch-composition'

export const TEST_SPAWN_TOKEN = 'test-spawn-token'

export type LaunchTestSources = {
  store: Pick<AgentSessionRecordStore, 'getRecord' | 'pinLaunchDirectory'> &
    Partial<Pick<AgentSessionRecordStore, 'selectWritableRecord' | 'requireWritableRecord'>>
  resolveWorkspacePath?: (workspaceId: string) => Promise<string>
  awaitHostAccount?: StructuredAgentLaunchSources['awaitHostAccount']
  /** The base env; none is an empty one. */
  resolveEnvironment?: () => Promise<NodeJS.ProcessEnv>
  resolveLaunchEnv?: (agent: string) => Record<string, string>
  resolveCommandSettings?: () => StructuredAgentCommandSettings
  prepareVisuals?: PrepareNativeChatVisuals
  resolveInstructions?: StructuredAgentLaunchSources['resolveInstructions']
  refreshAfterMissingProgram?: (askedAt: number) => Promise<void>
  readOnlySession?: (sessionId: string) => ReadOnlySessionMode | null
  resolveToolServers?: StructuredAgentLaunchSources['resolveToolServers']
  prepareLaunch?: StructuredAgentLaunchSources['prepareLaunch']
  resolveLinkedSkills?: StructuredAgentLaunchSources['resolveLinkedSkills']
  reportLinkedSkills?: StructuredAgentLaunchSources['reportLinkedSkills']
}

function definedEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  return Object.fromEntries(
    Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined)
  )
}

function launchSources(deps: LaunchTestSources): StructuredAgentLaunchSources {
  const resolveEnvironment = deps.resolveEnvironment
  const resolveBaseEnvironment = async () => definedEnv((await resolveEnvironment?.()) ?? {})
  return {
    store: {
      pinLaunchDirectory: (id, directory) => deps.store.pinLaunchDirectory(id, directory),
      selectWritableRecord: (id) => {
        if (deps.store.selectWritableRecord) {
          return deps.store.selectWritableRecord(id)
        }
        const record = deps.store.getRecord(id)
        return record ? { kind: 'writable', record } : { kind: 'missing' }
      },
      requireWritableRecord: (id) => {
        if (deps.store.requireWritableRecord) {
          return deps.store.requireWritableRecord(id)
        }
        const record = deps.store.getRecord(id)
        if (!record) {
          throw agentSessionRefusalError('agent_session_identity_required', {
            reason: 'recordMissing'
          })
        }
        return record
      }
    },
    resolveWorkspacePath: deps.resolveWorkspacePath ?? (async (id) => `/repos/${id}`),
    ...(deps.awaitHostAccount ? { awaitHostAccount: deps.awaitHostAccount } : {}),
    resolveBaseEnvironment,
    resolveAgentEnvironment: async (agent) => ({
      ...(await resolveBaseEnvironment()),
      ...deps.resolveLaunchEnv?.(agent)
    }),
    ...(deps.resolveLaunchEnv ? { resolveAgentLaunchEnv: deps.resolveLaunchEnv } : {}),
    ...(deps.resolveCommandSettings ? { resolveCommandSettings: deps.resolveCommandSettings } : {}),
    ...(deps.prepareVisuals ? { prepareVisuals: deps.prepareVisuals } : {}),
    ...(deps.resolveInstructions ? { resolveInstructions: deps.resolveInstructions } : {}),
    ...(deps.refreshAfterMissingProgram
      ? { refreshAfterMissingProgram: deps.refreshAfterMissingProgram }
      : {}),
    ...(deps.readOnlySession ? { readOnlySession: deps.readOnlySession } : {}),
    ...(deps.resolveToolServers ? { resolveToolServers: deps.resolveToolServers } : {}),
    ...(deps.prepareLaunch ? { prepareLaunch: deps.prepareLaunch } : {}),
    ...(deps.resolveLinkedSkills ? { resolveLinkedSkills: deps.resolveLinkedSkills } : {}),
    ...(deps.reportLinkedSkills ? { reportLinkedSkills: deps.reportLinkedSkills } : {})
  }
}

/** Sealed with a spawn token, as an adapter's start calls it; with none, the unsealed read. */
function withTestSpawnToken<L>(
  definition: StructuredAgentDefinition,
  sources: StructuredAgentLaunchSources,
  part: StructuredAgentLaunchPartResolver<L>,
  defaultToken: string | null
) {
  const resolve = composeStructuredLaunch(definition, sources, part)
  const read = composeStructuredLaunchRead(definition, sources, part)
  return (input: {
    identity: AgentSessionJournalIdentity
    spawnToken?: string | null
    permissionMode?: AgentChatPermissionChoice
    resumeAccount?: StructuredLaunchRequest['resumeAccount']
  }) => {
    const spawnToken = input.spawnToken === undefined ? defaultToken : input.spawnToken
    return spawnToken === null
      ? read(input.identity)
      : resolve({
          identity: input.identity,
          resumeAccount: input.resumeAccount,
          spawnToken,
          ...(input.permissionMode ? { permissionMode: input.permissionMode } : {})
        })
  }
}

/** Unsealed unless a token is passed: the env an agent part produced, before the seal. */
export function createCodexStructuredLaunchResolver(
  deps: LaunchTestSources &
    Omit<CodexStructuredLaunchPartDeps, 'savedSession'> &
    Partial<Pick<CodexStructuredLaunchPartDeps, 'savedSession'>>
) {
  return withTestSpawnToken(
    CODEX_STRUCTURED_AGENT,
    launchSources(deps),
    codexStructuredLaunchPart({ savedSession: { hasProviderTurn: async () => false }, ...deps }),
    null
  )
}

/** Unsealed unless a token is passed: the env an agent part produced, before the seal. */
export function createAcpStructuredLaunchResolver(
  spec: AcpLaunchSpec,
  deps: LaunchTestSources &
    Omit<AcpStructuredLaunchPartDeps, 'dataDirectory'> &
    Partial<Pick<AcpStructuredLaunchPartDeps, 'dataDirectory'>>
) {
  return withTestSpawnToken(
    acpStructuredAgentDefinition(spec),
    launchSources(deps),
    acpStructuredLaunchPart(spec, { dataDirectory: '/orca-data', ...deps }),
    null
  )
}

/** Unsealed unless a token is passed: the env an agent part produced, before the seal. */
export function createPiRpcLaunchResolver(
  deps: LaunchTestSources &
    Omit<PiRpcLaunchPartDeps, 'dataDirectory'> &
    Partial<Pick<PiRpcLaunchPartDeps, 'dataDirectory'>>
) {
  const resolve = withTestSpawnToken(
    PI_RPC_AGENT,
    launchSources(deps),
    piRpcLaunchPart({ dataDirectory: '/orca-data', ...deps }),
    null
  )
  return (identity: AgentSessionJournalIdentity, spawnToken: string | null = null) =>
    resolve({ identity, spawnToken })
}

/** Seal Claude with TEST_SPAWN_TOKEN unless overridden; resolveEnv overlays resolveInheritedEnv, which defaults to process.env. */
export function createClaudeStructuredLaunchResolver(
  deps: Omit<LaunchTestSources, 'resolveEnvironment' | 'resolveLaunchEnv'> &
    Pick<ClaudeEnvDeps, 'resolveInheritedEnv'> & {
      resolveEnv?: () => Record<string, string> | undefined
    } & ClaudeStructuredLaunchPartDeps
) {
  const { resolveEnv, resolveInheritedEnv } = deps
  return withTestSpawnToken(
    CLAUDE_STRUCTURED_AGENT,
    launchSources({
      ...deps,
      resolveEnvironment: resolveInheritedEnv ?? (async () => process.env),
      ...(resolveEnv ? { resolveLaunchEnv: () => resolveEnv() ?? {} } : {})
    }),
    claudeStructuredLaunchPart(deps),
    TEST_SPAWN_TOKEN
  )
}
