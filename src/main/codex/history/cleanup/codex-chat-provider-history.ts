// Applies a confirmed native-chat history action through Codex's own per-profile command.
import { runProcess } from '@orca/process-host'
import { isAbsolute, join } from 'node:path'
import { configuredAdditionalCodexHomePaths } from '../../../ai-vault/discovery/ai-vault-session-sources-registry'
import { installedManagedAgentCommand } from '../../../managed-agent-cli/managed-agent-cli-registry'
import { WINDOWS_ONLY_AGENT_CLI_DIR } from '../../../codex-cli/windows-only-agent-cli'
import { rolloutMatchesThread } from './codex-provider-history-rollout-id'
import type {
  OrcaChatDeleteOptions,
  ProviderHistoryChange
} from '../../../../shared/agent-session/chat-deletion/orca-chat-delete'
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
const HISTORY_OPTIONS_TIMEOUT_MS = 75_000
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

async function supportedCodexHistoryActions(
  actions: readonly ProviderHistoryChange[]
): Promise<OrcaChatDeleteOptions> {
  const references = createCodexRolloutHistoryReferencesClient(
    AbortSignal.timeout(COMMAND_TIMEOUT_MS)
  )
  let program: string
  try {
    program = await resolveHistoryCommand(references)
  } finally {
    await references.close()
  }
  const supported = await Promise.all(
    actions.map(async (action) =>
      runProcess({ program, args: [action, '--help'], timeoutMs: COMMAND_TIMEOUT_MS })
        .then(({ code, stdout, stderr, timedOut, outputTruncated }) => {
          if (timedOut || outputTruncated) {
            return null
          }
          if (code === 0 && stdout.includes(`codex ${action} `)) {
            return true
          }
          return stderr.includes(`unrecognized subcommand '${action}'`) ? false : null
        })
        .catch(() => null)
    )
  )
  return {
    actions: actions.filter((_, index) => supported[index] === true),
    ...(supported.includes(null) ? { historyCheckUnavailable: true } : {})
  }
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

export async function availableCodexHistoryActions(
  settings: CodexHistorySettings,
  ids: readonly string[],
  requestedAction?: ProviderHistoryChange
): Promise<OrcaChatDeleteOptions> {
  const commandOptions = await supportedCodexHistoryActions(
    requestedAction ? [requestedAction] : ['archive', 'delete']
  )
  const { actions: commands } = commandOptions
  if (commands.length === 0 || ids.length === 0) {
    return { ...commandOptions, actions: [] }
  }
  const references = createCodexRolloutHistoryReferencesClient(
    AbortSignal.timeout(HISTORY_OPTIONS_TIMEOUT_MS)
  )
  try {
    const ownership = await references.listHistoryHomes(
      settings,
      configuredAdditionalCodexHomePaths()
    )
    const threads: { id: string; path: string }[] = []
    for (const rawId of ids) {
      const id = rawId.toLowerCase()
      let found = false
      for (const home of ownership.homes) {
        const row = await references.readHistoryThread(home, id)
        if (row) {
          if (!(await references.isHistoryThreadSafe(row, home, id, ownership))) {
            return { ...commandOptions, actions: [] }
          }
          found = true
          threads.push({ id, path: row.filePath })
        }
      }
      if (!found) {
        return { ...commandOptions, actions: [] }
      }
    }
    if (!commands.includes('delete')) {
      return commandOptions
    }
    const forkCheck = await checkCodexHistoryForks(references, ownership.homes, threads).catch(
      () => 'unavailable' as const
    )
    return forkCheck === 'clear'
      ? commandOptions
      : {
          ...commandOptions,
          actions: commands.filter((action) => action !== 'delete'),
          ...(forkCheck === 'unavailable' ? { historyCheckUnavailable: true } : {})
        }
  } finally {
    await references.close()
  }
}

async function checkCodexHistoryForks(
  references: ReturnType<typeof createCodexRolloutHistoryReferencesClient>,
  homes: readonly string[],
  threads: readonly { id: string; path: string }[]
): Promise<'clear' | 'blocked' | 'unavailable'> {
  if (!(await references.scan(homes)) || (await references.refresh?.(homes)) !== true) {
    return 'unavailable'
  }
  for (const { id, path } of threads) {
    const physicalId = codexPhysicalRolloutId(path)
    if (!physicalId) {
      return 'unavailable'
    }
    if ((await references.hasAttachedChild(id)) || (await references.isReferenced(physicalId))) {
      return 'blocked'
    }
  }
  return 'clear'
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
          await writerLocks.prepare(homes, extractCodexLockIds(indexed.filePath), signal)
          if (
            !(await references.isHistoryThreadSafe(indexed, home, id, ownership)) ||
            (action === 'delete' &&
              (await checkCodexHistoryForks(references, homes, [
                { id, path: indexed.filePath }
              ])) !== 'clear') ||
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
