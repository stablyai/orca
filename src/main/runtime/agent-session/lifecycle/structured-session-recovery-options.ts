import { realpath, stat } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { isNativeLocalLocation } from '../../../../shared/execution-host/execution-host'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { agentSessionProviderHandleChainHead } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { getClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { findCodexStoreRollout } from '../../../codex/history/rollouts/codex-store-rollout'
import { agentSessionPinnedLaunchDirectory } from '../records/agent-session-record-launch-directory'
import { structuredAgentRuntimeMetadata } from '../installation/structured-agent-runtime-metadata'
import type { StructuredAgentTranscriptImport } from '../../../native-chat/conversation-adoption/structured-agent-cli-conversations'
import { resolveSessionFilePath } from '../../../native-chat/session-file-resolver'

export type RecoveryContextCache = {
  key?: string
  path?: string
  pending?: Promise<string | null>
}

/** One located native file and one flight per source; no transcript content is retained. */
async function readableContext(
  cache: RecoveryContextCache,
  key: string,
  store: string,
  importer: StructuredAgentTranscriptImport,
  provider: string,
  locate: () => Promise<string | null>
): Promise<string | null> {
  if (cache.key === key && cache.pending) {
    return cache.pending
  }
  const previous = cache.key === key ? cache.path : undefined
  const admittedFile = async (candidate: string | null | undefined) => {
    const path =
      candidate && (await importer.admitTranscriptPath({ store, transcriptPath: candidate }))
    if (!path || !isAbsolute(path)) {
      return null
    }
    const file = await stat(path).catch(() => null)
    return file?.isFile() && (provider !== 'codex' || file.size > 0) ? path : null
  }
  const run = async () => {
    return (await admittedFile(previous)) ?? admittedFile(await locate())
  }
  const pending = run().catch((error: unknown) => {
    console.warn('Could not locate saved chat context', error)
    return null
  })
  Object.assign(cache, { key, path: undefined, pending })
  try {
    const path = await pending
    if (cache.pending === pending) {
      cache.path = path ?? undefined
    }
    return path
  } finally {
    if (cache.pending === pending) {
      cache.pending = undefined
    }
  }
}

/** Facts are rederived at action time; only the identified readable content is reusable. */
export async function structuredSessionRecoveryOptions(
  record: AgentSessionRecord | null,
  launchEnv: NodeJS.ProcessEnv,
  input: {
    cache: RecoveryContextCache
    resolveWorkspacePath?: (workspaceId: string) => Promise<string>
    assertCurrent?: () => void
  }
): Promise<{ canSwitchAccount: boolean; canSwitchCodexAccount?: true; transcriptPath?: string }> {
  const metadata = record && structuredAgentRuntimeMetadata(record.provider)
  const head = record && agentSessionProviderHandleChainHead(record.providerHandleChain)
  const importer = metadata?.transcriptImport
  if (!record || !metadata || !head || !importer || importer.readableContext.kind !== 'file') {
    return { canSwitchAccount: false }
  }
  try {
    const accountHome =
      record.provider === 'codex'
        ? (record.launchedAccount?.accountHome ?? record.accountHome)
        : record.accountHome
    const store = importer.conversationStore({ accountHome, launchEnv })
    if (!store) {
      return { canSwitchAccount: false }
    }
    const source = {
      provider: record.provider,
      handle: head,
      accountHome,
      store,
      providerSessionId: metadata.sessionHistory.rowSessionId(head),
      workspaceCwd:
        agentSessionPinnedLaunchDirectory(record) ??
        (await input.resolveWorkspacePath?.(record.location.workspaceId)) ??
        ''
    }
    const key = JSON.stringify([record.providerHandleChain, source])
    const assertCurrent = input.assertCurrent
    const provider = record.provider
    const transcriptPath = await readableContext(
      input.cache,
      key,
      store,
      importer,
      provider,
      () => {
        if (assertCurrent && provider === 'claude') {
          return resolveSessionFilePath('claude', source.providerSessionId, {
            assertCurrent,
            strictErrors: true,
            cwd: source.workspaceCwd,
            claudeProjectsDir: store
          })
        }
        if (assertCurrent && provider === 'codex') {
          return findCodexStoreRollout(store, source.providerSessionId, {
            assertCurrent,
            strictErrors: true
          })
        }
        return importer.handleNamesTranscript
          ? importer.admitTranscriptPath({ store, transcriptPath: head.handle.nativeId })
          : importer.findTranscript({ ...source, launchEnv })
      }
    )
    if (!transcriptPath) {
      return { canSwitchAccount: false }
    }
    if (assertCurrent) {
      assertCurrent()
      return { canSwitchAccount: false, transcriptPath }
    }
    if (
      provider === 'codex' &&
      isNativeLocalLocation(record.location) &&
      metadata.launchFollowsSelection?.()
    ) {
      return { canSwitchAccount: false, canSwitchCodexAccount: true, transcriptPath }
    }
    const router = getClaudeProfileRouter()
    let canSwitchAccount = false
    if (
      router &&
      record.provider === 'claude' &&
      record.location.wslDistro === null &&
      metadata.launchFollowsSelection?.()
    ) {
      try {
        const roots = await Promise.all(
          [
            store,
            ...(await router.accountSelectionHomes(launchEnv)).map((home) => join(home, 'projects'))
          ].map((root) => realpath(root))
        )
        canSwitchAccount = roots.every((root) => root === roots[0])
      } catch {
        canSwitchAccount = false
      }
    }
    return { canSwitchAccount, transcriptPath }
  } catch (error) {
    console.warn('Could not read chat recovery options', error)
    return { canSwitchAccount: false }
  }
}
