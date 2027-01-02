// Claude Code and Codex keep files of their own for every chat, named by its conversation. A deleted
// bot's go with it, from every home Orca knows, unless something Orca can see still needs one.
import { readdir, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { mapWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { parseWslUncPath } from '#shared/file-access/wsl-paths'
import { deleteHostAiVaultSessionsPermanently } from '../../ai-vault/deletion/host-session-delete'
import { claudeProjectsRootDirs } from '../../ai-vault/discovery/session-scanner-roots'
import { rowConversationOwners } from '../../ai-vault/structured-sessions/history-row-ownership-lookup'
import { assertClaudeProfileHistoryScanned } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { listHostCodexRolloutHomes } from '../../codex/history/cleanup/codex-host-rollout-homes'
import { createCodexRolloutHistoryReferencesClient } from '../../codex/history/cleanup/codex-rollout-history-references-client'
import { codexRolloutThreadId } from '../../codex/history/cleanup/codex-rollout-names'
import { deleteCodexRolloutsPermanently } from '../../codex/history/cleanup/codex-rollout-permanent-delete'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'

type CopyAgent = 'claude' | 'codex'
type Conversation = { agent: CopyAgent; id: string }
type DeletedConversation = Conversation & { deletedAt?: number }
type Copy = Conversation & { filePath: string }

export const isCopyAgent = (agent: string): agent is CopyAgent =>
  agent === 'claude' || agent === 'codex'

/** Deletes every copy of these conversations, and answers the agents that keep one: it is in use, was
 *  written to after its chat was deleted, or a file or folder refused. None found is none left: Claude
 *  Code clears old chats by itself. */
export async function deleteAgentCopies(
  runtime: OrcaRuntimeService,
  store: Parameters<typeof rowConversationOwners>[0],
  leaving: ReadonlySet<string>,
  conversations: readonly DeletedConversation[]
): Promise<string[]> {
  const hostStore = runtime.parts.host.requireStore()
  const left = new Set<string>()
  const copiesOf = async (agent: CopyAgent, roots: readonly string[]): Promise<Copy[]> => {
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
    const found = (await Promise.all(roots.map((dir) => list(dir, agent === 'codex')))).flat()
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
  const isFree = async (
    copies: readonly Copy[],
    file: { agent: string; filePath: string }
  ): Promise<boolean> => {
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
      )) &&
      !(await writtenAfter(deletedAt(id), [
        file.filePath,
        ...copies.flatMap((copy) => (copy.id === id ? copy.filePath : []))
      ]))
    )
  }
  /** A helper chat has no time of its own, so the earliest counts. */
  const deletedAt = (id: string): number => {
    const own = conversations.filter((held) => held.id === id)
    return Math.min(...(own.length > 0 ? own : conversations).map((held) => held.deletedAt ?? 0))
  }
  const deleteClaude = async () => {
    const roots = claudeProjectsRootDirs({})
    await assertClaudeProfileHistoryScanned('projects', roots).catch(() => left.add('claude'))
    const copies = await copiesOf('claude', roots)
    await deleteHostAiVaultSessionsPermanently(copies, (file) => isFree(copies, file))
    return copiesOf('claude', roots)
  }
  const deleteCodex = async () => {
    const homes = await listHostCodexRolloutHomes(hostStore.getSettings())
    // Reading a folder inside WSL can start a stopped distro, so what it holds stays unknown.
    const inWsl = homes.protectedRoots.filter((root) => parseWslUncPath(root))
    if (inWsl.length > 0) {
      left.add('codex')
    }
    const roots = [...homes.homes, ...homes.protectedRoots].flatMap((home) =>
      inWsl.includes(home) ? [] : [join(home, 'sessions'), join(home, 'archived_sessions')]
    )
    const copies = await copiesOf('codex', roots)
    if (copies.length > 0) {
      // Reads which chats were forked from which, in a thread of its own.
      const references = createCodexRolloutHistoryReferencesClient(new AbortController().signal)
      await deleteCodexRolloutsPermanently(
        copies,
        (file) => isFree(copies, file),
        async () => homes,
        references
      )
        .finally(() => references.save())
        .finally(() => references.close())
    }
    return copiesOf('codex', roots)
  }
  for (const [agent, deleteCopies] of [
    ['claude', deleteClaude],
    ['codex', deleteCodex]
  ] as const) {
    if (!conversations.some((held) => held.agent === agent)) {
      continue
    }
    // One agent's failure never keeps the other's copies.
    const kept = await deleteCopies().catch((error: unknown) => {
      console.warn(`[chat-delete] could not delete the copies in ${agent}`, error)
      return [agent]
    })
    if (kept.length > 0) {
      left.add(agent)
    }
  }
  return [...left].sort()
}

/** Whether somebody went on in a conversation since: in any copy of it, or in a file Claude Code keeps
 *  beside one. Also true when that can't be read. */
async function writtenAfter(time: number, copies: readonly string[]): Promise<boolean> {
  try {
    for (const copy of copies) {
      const beside = await readdir(copy.replace(/\.jsonl$/, ''), {
        recursive: true,
        withFileTypes: true
      }).catch(absentAs([]))
      // Not the folders: deleting a file in one dates it too.
      const files = beside.filter((entry) => !entry.isDirectory())
      for (const path of [copy, ...files.map((entry) => join(entry.parentPath, entry.name))]) {
        const written = (await stat(path).catch(absentAs(null)))?.mtimeMs ?? 0
        // `time` is in whole milliseconds.
        if (Math.floor(written) > time) {
          return true
        }
      }
    }
    return false
  } catch {
    return true
  }
}

const absentAs =
  <T>(value: T) =>
  (error: unknown): T => {
    if (isDefinitiveAbsence(error)) {
      return value
    }
    throw error
  }

const conversationIn = (agent: CopyAgent, filePath: string): string | null =>
  agent === 'codex'
    ? codexRolloutThreadId(filePath)
    : filePath.endsWith('.jsonl')
      ? basename(filePath, '.jsonl')
      : null
