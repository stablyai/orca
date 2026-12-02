// Applies a confirmed native-chat history action through Codex's own per-profile command.
import { runProcess } from '@orca/process-host'
import { isAbsolute, join } from 'node:path'
import { configuredAdditionalCodexHomePaths } from '../../../ai-vault/discovery/ai-vault-session-sources-registry'
import { installedManagedAgentCommand } from '../../../managed-agent-cli/managed-agent-cli-registry'
import { WINDOWS_ONLY_AGENT_CLI_DIR } from '../../../codex-cli/windows-only-agent-cli'
import { rolloutMatchesThread } from './codex-provider-history-rollout-id'
import type { ProviderHistoryChange } from '../../../../shared/agent-session/chat-deletion/orca-chat-delete'
import { codexPhysicalRolloutId } from '../../../native-chat/transcript-history/codex/codex-rollout-history-source'
import { forEachSessionFile } from '../../../ai-vault/discovery/session-scanner-discovery'
import { invalidateDeletedAiVaultSessionPaths } from '../../../ai-vault/deletion/host-session-delete'
import { createCodexRolloutHistoryReferencesClient } from './codex-rollout-history-references-client'
import type {
  CodexHistorySettings,
  CodexHistoryThread
} from './codex-rollout-history-references-protocol'
import { createCodexWriterLockSession, extractCodexLockIds } from './codex-rollout-writer-lock'
import { holdCodexRolloutForDeletion } from '../rollouts/codex-rollout-deletion-guard'

const COMMAND_TIMEOUT_MS = 15_000
const CLEANUP_TIMEOUT_MS = 90_000
const CODEX_EXTENSIONS = new Set(['.jsonl', '.zst'])
const UUID_PATTERN = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

async function resolveHistoryCommand(
  references: ReturnType<typeof createCodexRolloutHistoryReferencesClient>
): Promise<string> {
  const resolved = await references.resolveHistoryCommand()
  return isAbsolute(resolved) && !resolved.startsWith(WINDOWS_ONLY_AGENT_CLI_DIR)
    ? resolved
    : (installedManagedAgentCommand('codex') ?? resolved)
}

export async function codexHistoryActions(): Promise<ProviderHistoryChange[]> {
  const references = createCodexRolloutHistoryReferencesClient(
    AbortSignal.timeout(COMMAND_TIMEOUT_MS)
  )
  let program: string
  try {
    program = await resolveHistoryCommand(references)
  } finally {
    await references.close()
  }
  const actions: ProviderHistoryChange[] = ['archive', 'delete']
  const supported = await Promise.all(
    actions.map(async (action) =>
      runProcess({ program, args: [action, '--help'], timeoutMs: COMMAND_TIMEOUT_MS })
        .then(({ code, stdout }) => code === 0 && stdout.includes(`codex ${action} `))
        .catch(() => false)
    )
  )
  return actions.filter((_, index) => supported[index])
}

async function listThreadFiles(
  homes: readonly string[],
  sessionId: string,
  action: ProviderHistoryChange,
  signal: AbortSignal
): Promise<string[]> {
  const files: string[] = []
  const folders = action === 'archive' ? ['sessions'] : ['sessions', 'archived_sessions']
  await Promise.all(
    homes.flatMap((home) =>
      folders.map((folder) =>
        forEachSessionFile(
          join(home, folder),
          'codex',
          [],
          { extensions: CODEX_EXTENSIONS, strictErrors: true, signal },
          (path) => {
            if (rolloutMatchesThread(path, sessionId)) {
              files.push(path)
            }
          }
        )
      )
    )
  )
  return files
}

export async function canManageCodexChatHistory(
  settings: CodexHistorySettings,
  ids: readonly string[]
): Promise<boolean> {
  const references = createCodexRolloutHistoryReferencesClient(
    AbortSignal.timeout(COMMAND_TIMEOUT_MS)
  )
  try {
    const ownership = await references.listHistoryHomes(
      settings,
      configuredAdditionalCodexHomePaths()
    )
    for (const rawId of ids) {
      const id = rawId.toLowerCase()
      let found = false
      for (const home of ownership.homes) {
        const row = await references.readHistoryThread(home, id)
        if (row) {
          if (!(await references.isHistoryThreadSafe(row, home, id, ownership))) {
            return false
          }
          found = true
        }
      }
      if (!found) {
        return false
      }
    }
    return ids.length > 0
  } finally {
    await references.close()
  }
}

function sameIndexedThread(
  current: CodexHistoryThread | null,
  expected: CodexHistoryThread
): boolean {
  return (
    current !== null &&
    current.filePath === expected.filePath &&
    current.databasePath === expected.databasePath &&
    current.archived === expected.archived
  )
}

export async function applyCodexChatHistoryAction(
  settings: CodexHistorySettings,
  ids: readonly string[],
  action: ProviderHistoryChange,
  stillExclusive: () => boolean
): Promise<boolean> {
  const signal = AbortSignal.timeout(CLEANUP_TIMEOUT_MS)
  const references = createCodexRolloutHistoryReferencesClient(signal)
  const writerLocks = createCodexWriterLockSession()
  const touched: string[] = []
  try {
    const ownership = await references.listHistoryHomes(
      settings,
      configuredAdditionalCodexHomePaths()
    )
    const { homes } = ownership
    const program = await resolveHistoryCommand(references)
    for (const rawId of ids) {
      signal.throwIfAborted()
      const id = rawId.toLowerCase()
      if (!UUID_PATTERN.test(id)) {
        return false
      }
      for (const home of homes) {
        const indexed = await references.readHistoryThread(home, id)
        if (!indexed || (action === 'archive' && indexed.archived)) {
          continue
        }
        const release = await holdCodexRolloutForDeletion(indexed.filePath)
        try {
          const physicalId = codexPhysicalRolloutId(indexed.filePath)
          await writerLocks.prepare(homes, extractCodexLockIds(indexed.filePath), signal)
          if (
            !(await references.isHistoryThreadSafe(indexed, home, id, ownership)) ||
            (action === 'delete' &&
              (!physicalId ||
                !(await references.scan(homes)) ||
                (await references.refresh?.(homes)) !== true ||
                (await references.hasAttachedChild(id)) ||
                (await references.isReferenced(physicalId)))) ||
            (await writerLocks.isOpen(homes, indexed.filePath, signal)) ||
            !sameIndexedThread(await references.readHistoryThread(home, id), indexed) ||
            !stillExclusive()
          ) {
            return false
          }
          // The command can change the rollout even if verification fails.
          touched.push(indexed.filePath)
          const result = await runProcess({
            program,
            args: action === 'delete' ? ['delete', id, '--force'] : ['archive', id],
            env: { ...process.env, CODEX_HOME: home },
            timeoutMs: COMMAND_TIMEOUT_MS,
            signal
          })
          const remaining = await references.readHistoryThread(home, id)
          if (
            result.code !== 0 ||
            (action === 'archive' ? remaining?.archived !== true : remaining !== null)
          ) {
            return false
          }
        } finally {
          release()
        }
      }
      // A copy in another managed history must not be reported as cleaned up.
      if ((await listThreadFiles(homes, id, action, signal)).length !== 0) {
        return false
      }
    }
    return true
  } finally {
    await references.close()
    await invalidateDeletedAiVaultSessionPaths(touched)
  }
}
