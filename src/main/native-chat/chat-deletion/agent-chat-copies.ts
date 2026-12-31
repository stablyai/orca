// Claude Code and Codex keep files of their own for every chat, named by its conversation. A deleted
// bot's go with it, from every home Orca knows, unless something Orca can see still needs one.
import { readdir } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { mapWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { deleteHostAiVaultSessionsPermanently } from '../../ai-vault/deletion/host-session-delete'
import { claudeProjectsRootDirs } from '../../ai-vault/discovery/session-scanner-roots'
import { rowConversationOwners } from '../../ai-vault/structured-sessions/history-row-ownership-lookup'
import { listHostCodexRolloutHomes } from '../../codex/history/cleanup/codex-host-rollout-homes'
import { createCodexRolloutHistoryReferencesClient } from '../../codex/history/cleanup/codex-rollout-history-references-client'
import { codexRolloutThreadId } from '../../codex/history/cleanup/codex-rollout-names'
import { deleteCodexRolloutsPermanently } from '../../codex/history/cleanup/codex-rollout-permanent-delete'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'

type CopyAgent = 'claude' | 'codex'
type Conversation = { agent: CopyAgent; id: string }
type Copy = Conversation & { filePath: string }

export const isCopyAgent = (agent: string): agent is CopyAgent =>
  agent === 'claude' || agent === 'codex'

/** Deletes every copy of these conversations, and answers the agents that may still have one: it is in
 *  use, or it wasn't found or deleted. */
export async function deleteAgentCopies(
  runtime: OrcaRuntimeService,
  store: Parameters<typeof rowConversationOwners>[0],
  leaving: ReadonlySet<string>,
  conversations: readonly Conversation[]
): Promise<string[]> {
  const hostStore = runtime.parts.host.requireStore()
  const codexHomes = await listHostCodexRolloutHomes(hostStore.getSettings())
  const roots: Record<CopyAgent, string[]> = {
    claude: claudeProjectsRootDirs({}),
    codex: [...codexHomes.homes, ...codexHomes.protectedRoots].flatMap((home) => [
      join(home, 'sessions'),
      join(home, 'archived_sessions')
    ])
  }
  const left = new Set<string>()
  const copiesOf = async (agent: CopyAgent): Promise<Copy[]> => {
    const list = (dir: string, recursive: boolean) =>
      readdir(dir, { recursive }).then(
        (names) => names.map((name) => join(dir, name)),
        (error: unknown) => {
          if (!isDefinitiveAbsence(error)) {
            left.add(agent)
          }
          return []
        }
      )
    const wanted = new Set(conversations.flatMap((held) => (held.agent === agent ? held.id : [])))
    const inRoots = wanted.size === 0 ? [] : roots[agent].map((dir) => list(dir, agent === 'codex'))
    const found = (await Promise.all(inRoots)).flat()
    // One folder per project, with its chats directly inside.
    const files =
      agent === 'codex'
        ? found
        : (await mapWithConcurrency(found, 16, (dir) => list(dir, false))).flat()
    return files.flatMap((filePath) => {
      const id = conversationIn(agent, filePath)
      return id && wanted.has(id) ? { agent, id, filePath } : []
    })
  }
  /** Asked right before each file goes, also for the helper chats Codex started from one of these. */
  const isFree = async (file: { agent: string; filePath: string }): Promise<boolean> => {
    const agent = file.agent === 'codex' ? 'codex' : 'claude'
    const id = conversationIn(agent, file.filePath)
    const { sleepingAgentSessionsByPaneKey: asleep = {} } =
      hostStore.getWorkspaceSession(LOCAL_EXECUTION_HOST_ID)
    return (
      id !== null &&
      rowConversationOwners(store)(agent, id).every(({ sessionId }) => leaving.has(sessionId)) &&
      !Object.values(asleep).some(({ providerSession }) => providerSession.id === id) &&
      !(await runtime.parts.chats.mayRunInAnotherTerminal(
        { agent, providerSession: { key: 'session_id', id } },
        ''
      ))
    )
  }
  const claude = await copiesOf('claude')
  const codex = await copiesOf('codex')
  await deleteHostAiVaultSessionsPermanently(claude, isFree)
  if (codex.length > 0) {
    // Reads which chats were forked from which, in a thread of its own.
    const references = createCodexRolloutHistoryReferencesClient(new AbortController().signal)
    await deleteCodexRolloutsPermanently(codex, isFree, async () => codexHomes, references)
      .finally(() => references.save())
      .finally(() => references.close())
  }
  const found = new Set([...claude, ...codex].map(({ id }) => id))
  const kept = [...(await copiesOf('claude')), ...(await copiesOf('codex'))]
  for (const { agent } of [...kept, ...conversations.filter(({ id }) => !found.has(id))]) {
    left.add(agent)
  }
  return [...left].sort()
}

const conversationIn = (agent: CopyAgent, filePath: string): string | null =>
  agent === 'codex'
    ? codexRolloutThreadId(filePath)
    : filePath.endsWith('.jsonl')
      ? basename(filePath, '.jsonl')
      : null
