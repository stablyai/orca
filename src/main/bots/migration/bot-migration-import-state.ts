// State validation, collision resolution, and setup checklist builders for destination bot moves.

import { createHash } from 'node:crypto'
import {
  BOT_MIGRATION_FORMAT_VERSION,
  botMigrationManifestHashInput,
  buildBotMigrationSetupChecklist,
  type BotMigrationCollisionSummary,
  type BotMigrationManifest,
  type BotMigrationSetupChecklist
} from '../../../shared/bots/bot-migration'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { BotMoveWorkspaceResolutionInput } from '../../../shared/rpc-contract/bots-move-params'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { AgentSessionRecordStore } from '../../runtime/agent-session/records/agent-session-record-store'
import type { BotController } from '../bot-controller'
import type { BotItemsRemote } from '../bot-items-ops'
import type { BotLookAroundStore } from '../bot-look-around-store'
import type { MigrationHostRuntime } from './bot-migration-host-info'
import { validateManifestHomeEntries } from './bot-migration-home-transfer'
import {
  findDestinationWorkspaceCandidates,
  resolveLinkedWorkspaceDecisions,
  type WorkspaceMigrationRuntime
} from './bot-migration-workspaces'
import {
  verifyTransferToken,
  type DestinationMoveJournalEntry
} from './bot-migration-journal-store'

export type BotMigrationDestinationRuntime = MigrationHostRuntime &
  WorkspaceMigrationRuntime & {
    bots: Pick<BotController, 'assertEnabled' | 'list' | 'deps' | 'serialize' | 'delete' | 'memory'>
    botItems: { store: () => Pick<BotItemsRemote, 'importBotMigration'> }
    lookAround: Pick<BotLookAroundStore, 'update' | 'flushed'> &
      Partial<Pick<BotLookAroundStore, 'flushDurable' | 'forget'>>
    listAutomations: () => readonly Automation[]
    openedAgentSessionRecordStore?: () => AgentSessionRecordStore | null
    openAgentSessionRecordStore?: () => Promise<AgentSessionRecordStore>
  }

export async function resolveImportRecordStore(
  runtime: Pick<
    BotMigrationDestinationRuntime,
    'openedAgentSessionRecordStore' | 'openAgentSessionRecordStore'
  >
): Promise<AgentSessionRecordStore | null> {
  return (
    runtime.openedAgentSessionRecordStore?.() ??
    (await runtime.openAgentSessionRecordStore?.()) ??
    getStructuredAgentSessionHost()?.deps.store ??
    null
  )
}

export function assertImportManifestIntegrity(
  manifest: BotMigrationManifest,
  expectedDigest: string
): void {
  if (manifest.version !== BOT_MIGRATION_FORMAT_VERSION) {
    throw new Error(`Unsupported migration manifest version ${String(manifest.version)}.`)
  }
  const actualDigest = createHash('sha256')
    .update(botMigrationManifestHashInput(manifest))
    .digest('hex')
  if (actualDigest !== expectedDigest) {
    throw new Error('Migration manifest digest verification failed.')
  }
  validateManifestHomeEntries(manifest.homeFiles)
}

export async function computeImportCollisions(
  runtime: BotMigrationDestinationRuntime,
  manifest: BotMigrationManifest,
  destinationName: string,
  allowIdRemap?: boolean
): Promise<{
  collisions: BotMigrationCollisionSummary
  destinationBotId: string
  destinationName: string
}> {
  const existingBots = runtime.bots.list()
  const sourceBotId = String(manifest.sourceBot.id ?? '')
  const botIdTaken = existingBots.some((entry) => entry.id === sourceBotId)
  const botNameTaken = existingBots.some(
    (entry) => entry.name.trim().toLowerCase() === destinationName.trim().toLowerCase()
  )
  if (botNameTaken) {
    throw new Error(
      `A bot named "${destinationName}" already exists on this computer. Pick another name.`
    )
  }
  if (botIdTaken && !allowIdRemap) {
    throw new Error(
      `Bot ID "${sourceBotId}" already exists on this computer. Confirm ID reassignment or abort.`
    )
  }

  const existingBotIds = new Set(existingBots.map((entry) => entry.id))
  let destinationBotId = sourceBotId
  if (botIdTaken) {
    let candidate = `${sourceBotId}-${manifest.moveId.slice(0, 8)}`
    let suffix = 2
    while (existingBotIds.has(candidate)) {
      candidate = `${sourceBotId}-${manifest.moveId.slice(0, 8)}-${suffix++}`
    }
    destinationBotId = candidate
  }

  const recordStore = await resolveImportRecordStore(runtime)
  const collidingChatIds = recordStore
    ? await recordStore.botMigration.checkCollisions(manifest.sourceChatIds)
    : []

  const occupiedChatIds = new Set([...manifest.sourceChatIds, ...collidingChatIds])
  const remappedChatIds: Record<string, string> = {}
  for (const chatId of manifest.sourceChatIds) {
    if (collidingChatIds.includes(chatId)) {
      let candidate = `${chatId}-m-${manifest.moveId.slice(0, 6)}`
      let n = 2
      while (occupiedChatIds.has(candidate)) {
        candidate = `${chatId}-m-${manifest.moveId.slice(0, 6)}-${n++}`
      }
      if (recordStore) {
        while ((await recordStore.botMigration.checkCollisions([candidate])).length > 0) {
          candidate = `${chatId}-m-${manifest.moveId.slice(0, 6)}-${n++}`
        }
      }
      occupiedChatIds.add(candidate)
      remappedChatIds[chatId] = candidate
    }
  }

  const existingAutoIds = new Set(runtime.listAutomations().map((entry) => entry.id))
  const collidingAutomationIds = manifest.automations
    .map((a) => String(a.id ?? ''))
    .filter((id) => existingAutoIds.has(id))

  return {
    collisions: {
      botIdTaken,
      botNameTaken,
      collidingChatIds,
      remappedChatIds,
      collidingItemUids: [],
      collidingAutomationIds
    },
    destinationBotId,
    destinationName
  }
}

export function buildImportChecklistForManifest(
  runtime: BotMigrationDestinationRuntime,
  manifest: BotMigrationManifest,
  workspaceResolutions: readonly BotMoveWorkspaceResolutionInput[] | undefined
): {
  checklist: BotMigrationSetupChecklist
  workspaceCandidates: ReturnType<typeof findDestinationWorkspaceCandidates>
  workspaceIdMap: Record<string, string>
  workspaceKindMap: Record<string, 'git-worktree' | 'folder'>
} {
  const srcBot = manifest.sourceBot
  const sourceHomeWorkspaceId =
    typeof srcBot.folderWorkspaceId === 'string' ? srcBot.folderWorkspaceId : ''
  const destProjects = new Set(runtime.listProjects().map((p) => p.id))
  const projectId = typeof srcBot.projectId === 'string' ? srcBot.projectId : null
  const skillProjects = Array.isArray(srcBot.skillProjects)
    ? srcBot.skillProjects.filter((v): v is string => typeof v === 'string')
    : []
  const missingSkillProjectIds = skillProjects.filter((id) => !destProjects.has(id))

  const candidates = findDestinationWorkspaceCandidates(runtime, manifest.linkedWorkspaces)
  const { workspaceIdMap, workspaceKindMap, unresolvedLinks } = resolveLinkedWorkspaceDecisions(
    manifest.linkedWorkspaces,
    candidates,
    workspaceResolutions
  )

  const disabledWithReason = manifest.automations.map((auto) => {
    const id = String(auto.id ?? '')
    const name = String(auto.name ?? id)
    const wsId = typeof auto.workspaceId === 'string' ? auto.workspaceId : null
    const needsRelink = wsId !== null && wsId !== sourceHomeWorkspaceId && !(wsId in workspaceIdMap)
    const hasConnector = Boolean(
      auto.bot &&
      typeof auto.bot === 'object' &&
      'resultsTo' in auto.bot &&
      auto.bot.resultsTo !== 'chat' &&
      auto.bot.resultsTo !== 'none'
    )
    const reason = needsRelink
      ? 'Target workspace was not linked on this computer.'
      : hasConnector
        ? 'Imported disabled; confirm connector bindings before turning back on.'
        : 'Imported disabled; enable manually when ready.'
    return { id, name, reason }
  })

  const ownToolServerNames = Array.isArray(srcBot.__ownToolServerNames)
    ? srcBot.__ownToolServerNames.filter((v): v is string => typeof v === 'string')
    : []
  const hostMcpServerNames = [
    ...(srcBot.hostMcpServers === true ? ['Host MCP servers (host configuration)'] : []),
    ...ownToolServerNames
  ]

  const checklist = buildBotMigrationSetupChecklist({
    agent: String(srcBot.agent ?? 'claude'),
    hasGitHub: Boolean(srcBot.github),
    hasGoogle: Boolean(
      srcBot.google || (Array.isArray(srcBot.googleAccounts) && srcBot.googleAccounts.length > 0)
    ),
    slackCount: Array.isArray(srcBot.slackApps) ? srcBot.slackApps.length : srcBot.slack ? 1 : 0,
    linearCount: Array.isArray(srcBot.linearWorkspaces)
      ? srcBot.linearWorkspaces.length
      : srcBot.linear
        ? 1
        : 0,
    discordCount: Array.isArray(srcBot.discordServers) ? srcBot.discordServers.length : 0,
    telegramCount: Array.isArray(srcBot.telegramBots) ? srcBot.telegramBots.length : 0,
    larkCount: Array.isArray(srcBot.larkApps) ? srcBot.larkApps.length : 0,
    hostMcpServerNames,
    projectId,
    hasProjectOnDestination: projectId === null || destProjects.has(projectId),
    skillProjectIds: skillProjects,
    missingSkillProjectIds,
    hasProjectSecretGrants:
      Array.isArray(srcBot.projectSecretGrants) && srcBot.projectSecretGrants.length > 0,
    hadToolCredentials: Boolean(srcBot.__hadLocalToolCredentials),
    chatCount: manifest.sourceChatIds.length,
    disabledAutomationCount: manifest.automations.length,
    disabledWithReason,
    workspacesNeedingRelink: unresolvedLinks
  })

  return { checklist, workspaceCandidates: candidates, workspaceIdMap, workspaceKindMap }
}

export function assertAuthorizedImportToken(
  entry: DestinationMoveJournalEntry,
  token: string
): void {
  if (Date.now() > entry.expiresAt) {
    throw new Error('Migration transfer token has expired.')
  }
  if (!verifyTransferToken(entry.transferTokenHash, token)) {
    throw new Error('Unauthorized or mismatched migration transfer token.')
  }
}
