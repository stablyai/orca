// The copies agents keep of deleted chats in files of their own: exactly these conversations, found as
// Session History lists them, and none that another chat holds or a terminal has open.
import type { AiVaultSession } from '#shared/ai-vault/contracts/ai-vault-types'
import { isAiVaultDeletableAgent } from '#shared/ai-vault/contracts/ai-vault-session-deletion'
import { deleteHostAiVaultSession } from '../../ai-vault/deletion/host-session-delete'
import { removeAiVaultSessionPathPermanently } from '../../ai-vault/deletion/ai-vault-remote-delete-registry'
import { listAiVaultSessions } from '../../ai-vault/listing/cached-session-list'
import { historyRowOwners } from '../../ai-vault/structured-sessions/history-row-ownership-lookup'
import { deleteWorkspaceCodexRollouts } from '../../codex/history/cleanup/codex-rollout-permanent-delete'
import { listHostCodexRolloutHomes } from '../../codex/history/cleanup/codex-host-rollout-homes'
import { structuredAgentRuntimeMetadata } from '../../runtime/agent-session/installation/structured-agent-runtime-metadata'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { DeletedChatConversation } from './deleted-chats'

/** Whether Orca can delete one conversation of this agent from the agent's own files. */
export function canDeleteAgentCopies(provider: string): boolean {
  const rows = structuredAgentRuntimeMetadata(provider)?.sessionHistory.rowAgents ?? []
  return rows.length > 0 && rows.every(isAiVaultDeletableAgent)
}

/** Deletes them; answers the agents that still hold one. */
export async function deleteAgentCopies(
  runtime: OrcaRuntimeService,
  folder: string,
  conversations: readonly DeletedChatConversation[]
): Promise<string[]> {
  const left = new Set(
    conversations.flatMap(({ provider }) => (canDeleteAgentCopies(provider) ? [] : [provider]))
  )
  const wanted = conversations.filter(({ provider }) => !left.has(provider))
  if (wanted.length === 0) {
    return [...left]
  }
  const { sessions } = await listAiVaultSessions({
    unlimited: true,
    force: true,
    scopePaths: [folder],
    scopeOnly: true,
    includeArchived: true
  })
  const owner = (row: AiVaultSession) =>
    wanted.find(
      ({ provider, providerSessionId }) =>
        historyRowOwners(row.agent).includes(provider) &&
        // A Codex helper's conversation is a file of its own.
        [row.sessionId, row.subagent?.parentSessionId].includes(providerSessionId)
    )
  const codex: AiVaultSession[] = []
  for (const row of sessions) {
    const held = owner(row)
    if (!held) {
      continue
    }
    if (await openInTerminal(runtime, row)) {
      left.add(held.provider)
    } else if (row.agent === 'codex') {
      codex.push(row)
    } else {
      const { outcome } = await deleteHostAiVaultSession(row, {
        removePath: removeAiVaultSessionPathPermanently
      })
      if (outcome !== 'deleted') {
        left.add(held.provider)
      }
    }
  }
  if (codex.length > 0) {
    const settings = runtime.parts.host.requireStore().getSettings()
    const { deleted } = await deleteWorkspaceCodexRollouts(
      codex.map(({ filePath }) => ({ agent: 'codex', filePath })),
      async () => true,
      () => listHostCodexRolloutHomes(settings)
    )
    if (deleted < codex.length) {
      left.add('codex')
    }
  }
  return [...left]
}

const openInTerminal = (runtime: OrcaRuntimeService, { agent, sessionId }: AiVaultSession) =>
  runtime.parts.chats.mayRunInAnotherTerminal(
    { agent, providerSession: { key: 'session_id', id: sessionId } },
    ''
  )
