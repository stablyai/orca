import { randomUUID } from 'node:crypto'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type {
  OldOrcaChatsDeletion,
  OldOrcaChatsPreview
} from '../../../../shared/workspace-cleanup/old-orca-chats'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { agentSessionRecordLastUsedAt } from '../../../runtime/agent-session/records/agent-session-record-forget'
import type { ChatHistorySweepSchedule } from './chat-history-sweep-schedule'
import type {
  ChatHistorySweepOptions,
  ChatHistorySweepParts
} from './deleted-workspace-chat-history'
import { profileStateWriterFailureOutcome } from '../../../persistence/profile-state/writer/profile-state-writer-errors'
import { reportChatHistoryCleanupRun } from '../../../telemetry/deleted-chats-telemetry'
import { listHostNativeChats, nativeWorkspaceChats } from './deleted-workspace-native-chats'
import { readListedFolders, readWorkspaceParents } from './deleted-workspace-folders'
import { groupChatsByGoneFolder } from './gone-workspace-folder-groups'
import { hasNewCleanupEntry } from '../workspace-cleanup-enabled-rules'

const OLD_CHATS_PREVIEW_CACHE_MS = 10 * 60_000
const OLD_CHATS_PREVIEW_TIMEOUT_MS = 60_000

type RetainedOldChatsPreview = {
  result: OldOrcaChatsPreview
  chats: OldOrcaChatSelection
}

async function previewDeletedWorkspaceOrcaChats(
  store: RuntimeStore,
  signal: AbortSignal
): Promise<AgentSessionRecord[]> {
  const listed = await readListedFolders(store, signal)
  if (!listed.complete) {
    return []
  }
  const parents = await readWorkspaceParents(store, listed, signal)
  if (parents.ids.size === 0) {
    return []
  }
  const groups = await groupChatsByGoneFolder(
    { signal, listed, parentIds: parents.ids },
    nativeWorkspaceChats(listHostNativeChats(), Date.now(), parents.botsRootPaths)
  )
  return [...groups.values()].flatMap(({ chats }) => chats)
}

export class OldOrcaChats {
  private enablingOrcaChatCleanup = false
  private enabledParts: ReadonlySet<string> = new Set()
  private oldChatsPreview: RetainedOldChatsPreview | null = null
  private measuringOldChats: Promise<OldOrcaChatsPreview | null> | null = null

  constructor(
    private readonly store: RuntimeStore,
    private readonly signal: AbortSignal,
    private readonly chatHistory: ChatHistorySweepSchedule
  ) {}

  get cleanupEnabled(): boolean {
    return this.enabledParts.size > 0
  }

  rememberEnabledParts(): void {
    this.enabledParts = this.chatHistory.enabledParts()
  }

  hasNewEnabledParts(): boolean {
    // The confirmation already owns the Orca backfill, including when its durable write notifies.
    const previous = this.enablingOrcaChatCleanup
      ? new Set([...this.enabledParts, 'orca-chats'])
      : this.enabledParts
    this.rememberEnabledParts()
    return hasNewCleanupEntry(this.enabledParts, previous)
  }

  async preview(): Promise<OldOrcaChatsPreview | null> {
    if (this.signal.aborted || this.store.getSettings().deleteOrcaChatsWithWorkspace) {
      return null
    }
    if (this.oldChatsPreview && Date.now() < this.oldChatsPreview.result.expiresAt) {
      return this.oldChatsPreview.result
    }
    this.measuringOldChats ??= this.measureOldOrcaChats().finally(() => {
      this.measuringOldChats = null
    })
    return this.measuringOldChats
  }

  private async measureOldOrcaChats(): Promise<OldOrcaChatsPreview | null> {
    const host = getStructuredAgentSessionHost()
    if (!host || host.deps.store.readOnly) {
      return null
    }
    const signal = AbortSignal.any([this.signal, AbortSignal.timeout(OLD_CHATS_PREVIEW_TIMEOUT_MS)])
    const records = await previewDeletedWorkspaceOrcaChats(this.store, signal)
    if (records.length === 0) {
      return null
    }
    const sizes = await host.deps.store.chatBytes(
      records.map((chat) => chat.sessionId),
      signal
    )
    if (signal.aborted || this.store.getSettings().deleteOrcaChatsWithWorkspace) {
      return null
    }
    let bytes = 0
    const chats = new Map<string, { bytes: number; lastUsedAt: number }>()
    for (const record of records) {
      const size = sizes.get(record.sessionId) ?? 0
      chats.set(record.sessionId, { bytes: size, lastUsedAt: agentSessionRecordLastUsedAt(record) })
      bytes += size
    }
    const result = {
      previewId: randomUUID(),
      chats: chats.size,
      bytes,
      expiresAt: Date.now() + OLD_CHATS_PREVIEW_CACHE_MS
    }
    this.oldChatsPreview = { result, chats }
    return result
  }

  async delete(previewId: string, replyBy: number): Promise<OldOrcaChatsDeletion> {
    const preview = this.oldChatsPreview
    if (preview?.result.previewId !== previewId || Date.now() >= preview.result.expiresAt) {
      return { status: 'expired' }
    }
    this.oldChatsPreview = null
    const { store } = this
    return this.chatHistory.deleteOrcaChats(preview.chats, replyBy, async () => {
      if (!store.updateSettingsAndFlush) {
        throw new Error('Durable settings are unavailable')
      }
      this.enablingOrcaChatCleanup = true
      try {
        await store.updateSettingsAndFlush(
          { deleteOrcaChatsWithWorkspace: true },
          { notifyListeners: true }
        )
      } finally {
        this.enablingOrcaChatCleanup = false
        this.rememberEnabledParts()
      }
    })
  }
}

export type OldOrcaChatSelection = ReadonlyMap<string, { bytes: number; lastUsedAt: number }>

export async function deleteOldOrcaChats(
  store: RuntimeStore,
  signal: AbortSignal,
  selected: OldOrcaChatSelection,
  replyBy: number,
  turnOn: () => Promise<void>,
  runSweep: (
    ids: ReadonlySet<string>,
    options: ChatHistorySweepOptions
  ) => Promise<ChatHistorySweepParts>,
  budgetMs: number
): Promise<OldOrcaChatsDeletion> {
  if (signal.aborted || Date.now() >= replyBy) {
    return { status: 'failed' }
  }
  try {
    await turnOn()
  } catch (error) {
    return {
      status:
        profileStateWriterFailureOutcome(error) === 'indeterminate' ? 'setting-unknown' : 'failed'
    }
  }
  const remaining = listHostNativeChats().filter(
    (chat) => selected.get(chat.sessionId)?.lastUsedAt === agentSessionRecordLastUsedAt(chat)
  )
  const ids = new Set(remaining.map((chat) => chat.sessionId))
  if (ids.size === 0) {
    return { status: 'done', deleted: 0, bytes: 0, left: selected.size }
  }

  const started = performance.now()
  const pending = new Set<string>()
  let uncertain = false
  let deleted = 0
  let bytes = 0
  let swept: Awaited<ReturnType<typeof runSweep>> | undefined
  try {
    swept = await runSweep(ids, {
      budgetEndsAt: started + budgetMs,
      orcaChatDeletion: {
        started: (sessionId) => pending.add(sessionId),
        settled: (sessionId, committed) => {
          const wasPending = pending.delete(sessionId)
          uncertain ||= committed === null && wasPending
          if (committed) {
            deleted += 1
            bytes += selected.get(sessionId)?.bytes ?? 0
          }
        }
      }
    })
  } catch (error) {
    console.warn('[workspace-cleanup] Deleting old Quibo chats stopped', error)
  }
  reportChatHistoryCleanupRun({
    trigger: 'settings',
    outcome: !swept ? 'failed' : (swept.telemetry?.outcome ?? 'completed'),
    orcaChatsOn: store.getSettings().deleteOrcaChatsWithWorkspace === true,
    transcriptsOn: store.getSettings().deleteAgentTranscriptsWithWorkspace === true,
    telemetry: swept?.telemetry,
    elapsedMs: performance.now() - started
  })
  if (uncertain || pending.size > 0) {
    return { status: uncertain || signal.aborted ? 'reply-unknown' : 'still-deleting' }
  }
  const left = selected.size - deleted
  // A sweep that threw before deleting any chat checked none of them.
  return swept?.notScanned || (!swept && deleted === 0)
    ? { status: 'not-checked', left }
    : { status: 'done', deleted, bytes, left }
}
