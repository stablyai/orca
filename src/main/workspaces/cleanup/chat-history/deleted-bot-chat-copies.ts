// Claude Code and Codex keep files of their own for every chat. A deleted bot's go with it: found as
// Session History lists them, and each only if it is this bot's alone at the moment it goes.
import { realpath } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { Bot } from '#shared/bot-types'
import type { AiVaultSession } from '#shared/ai-vault/contracts/ai-vault-types'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { isPathInsideOrEqual } from '#shared/file-access/cross-platform-path'
import { deleteHostAiVaultSessionsPermanently } from '../../../ai-vault/deletion/host-session-delete'
import { listAiVaultSessions } from '../../../ai-vault/listing/cached-session-list'
import { parseJsonObject } from '../../../ai-vault/parsing/session-json-object'
import { asRecord } from '../../../ai-vault/parsing/session-record-fields'
import { readCodexNonUserOrigin } from '../../../ai-vault/scanners/codex/session-scanner-codex-non-user-origin'
import { rowConversationOwners } from '../../../ai-vault/structured-sessions/history-row-ownership-lookup'
import { botHomeFolder, botsRootFolder } from '../../../bots/workspaces/bot-home'
import { isGone } from '../../../bots/workspaces/bot-home-removal'
import { listHostCodexRolloutHomes } from '../../../codex/history/cleanup/codex-host-rollout-homes'
import { createCodexRolloutHistoryReferencesClient } from '../../../codex/history/cleanup/codex-rollout-history-references-client'
import { deleteCodexRolloutsPermanently } from '../../../codex/history/cleanup/codex-rollout-permanent-delete'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import { checkCodexRolloutStillIdleInGoneFolder } from './codex-rollout-last-cwd'
import { isChatStillIdleInGoneFolder } from './transcript-last-cwd'
import { readCodexRolloutBytes } from '../../../native-chat/transcript-history/codex/codex-rollout-history-stream'
import { splitTranscriptStreamLines } from '../../../native-chat/transcript-streaming/transcript-stream-lines'

/** Written this recently by an agent Orca didn't just end itself, a file may still be in use. */
const IN_USE_MS = 5 * 60_000
const FIRST_LINE_MAX_BYTES = 16 * 1024 * 1024

/** The chat a Codex helper was started from, as the first line of its file says. */
async function codexHelperParent(filePath: string): Promise<string | null> {
  for await (const { line } of splitTranscriptStreamLines(
    readCodexRolloutBytes(filePath),
    FIRST_LINE_MAX_BYTES
  )) {
    const payload = asRecord(parseJsonObject(line)?.payload)
    return (payload && readCodexNonUserOrigin(payload)?.parentage?.parentThreadId) ?? null
  }
  return null
}

/** Answers the agents that still have a file of these chats. */
export async function deleteAgentCopies(
  runtime: OrcaRuntimeService,
  bot: Bot,
  store: Parameters<typeof rowConversationOwners>[0],
  /** The deleted chats' sessions, each with when Orca ended its agent for this delete. */
  leaving: ReadonlyMap<string, number | undefined>,
  agents: readonly string[]
): Promise<string[]> {
  const folders = [botHomeFolder(bot), join(await realpath(botsRootFolder()), bot.folder)]
  const { sessions, issues } = await listAiVaultSessions({
    unlimited: true,
    force: true,
    scopePaths: folders,
    scopeOnly: true,
    includeArchived: true
  })
  const rows = new Map(
    sessions.filter(({ agent }) => agents.includes(agent)).map((row) => [row.sessionId, row])
  )
  // A Codex helper has a file of its own; Claude's go with the chat they belong to.
  const helpers = [...rows.values()].filter((row) => row.subagentSource === 'codex')
  const helperParents = new Map<string, string | null>()
  for (const { sessionId, filePath } of helpers) {
    helperParents.set(sessionId, await codexHelperParent(filePath).catch(() => null))
  }
  const ownersOf = (row: AiVaultSession) => rowConversationOwners(store)(row.agent, row.sessionId)
  /** The deleted session whose copy this is; none when anyone else holds it too. */
  const ownerOf = (row: AiVaultSession): string | undefined => {
    const owners = ownersOf(row)
    const parent = rows.get(helperParents.get(row.sessionId) ?? '')
    if (owners.length === 0) {
      return parent ? ownerOf(parent) : undefined
    }
    return owners.every(({ sessionId }) => leaving.has(sessionId)) ? owners[0].sessionId : undefined
  }
  const mayRunElsewhere = async ({ agent, sessionId: id }: AiVaultSession) => {
    const { sleepingAgentSessionsByPaneKey: asleep = {} } = runtime.parts.host
      .requireStore()
      .getWorkspaceSession(LOCAL_EXECUTION_HOST_ID)
    return (
      Object.values(asleep).some(({ providerSession }) => providerSession.id === id) ||
      runtime.parts.chats.mayRunInAnotherTerminal(
        { agent, providerSession: { key: 'session_id', id } },
        ''
      )
    )
  }
  const isFolder = (cwd: string) => folders.some((folder) => isPathInsideOrEqual(folder, cwd))
  const targets = [...rows.values()].filter(ownerOf)
  const mayGo = async ({ filePath }: { filePath: string }): Promise<boolean> => {
    const row = targets.find(({ sessionId }) => basename(filePath).includes(sessionId))
    const owner = row && ownerOf(row)
    if (!owner || (await mayRunElsewhere(row))) {
      return false
    }
    // Changed after its agent ended: somebody else writes it.
    const endedAt = leaving.get(owner)
    const rule = { idleMs: endedAt === undefined ? IN_USE_MS : 0, isFolder }
    const now = endedAt ?? Date.now()
    return row.agent === 'codex'
      ? (await checkCodexRolloutStillIdleInGoneFolder(filePath, rule, now)) === 'eligible'
      : isChatStillIdleInGoneFolder(filePath, rule, now)
  }
  const of = (codex: boolean) => targets.filter(({ agent }) => (agent === 'codex') === codex)
  await deleteHostAiVaultSessionsPermanently(of(false), mayGo)
  if (of(true).length > 0) {
    const settings = runtime.parts.host.requireStore().getSettings()
    // Reads which chats were forked from which, in a thread of its own.
    const references = createCodexRolloutHistoryReferencesClient(new AbortController().signal)
    await deleteCodexRolloutsPermanently(
      of(true),
      mayGo,
      () => listHostCodexRolloutHomes(settings),
      references
    ).finally(() => references.close())
  }
  const held = [...rows.values()].filter((row) =>
    ownersOf(row).some(({ sessionId }) => leaving.has(sessionId))
  )
  const left = new Set<string>()
  for (const { agent, filePath } of new Set([...targets, ...held])) {
    if (!(await isGone(filePath))) {
      left.add(agent)
    }
  }
  // Files that couldn't be read are not known to be gone.
  for (const { agent, kind } of issues) {
    if (
      kind !== 'notice' &&
      agents.includes(agent) &&
      !targets.some((row) => row.agent === agent)
    ) {
      left.add(agent)
    }
  }
  return [...left]
}
