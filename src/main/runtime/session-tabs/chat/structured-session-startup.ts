import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { getProfileUserDataPath } from '../../../orca-profiles/profile-storage-paths'
import { ensureStructuredAgentSessionHostUnlessRefused } from '../../agent-session/installation/structured-agent-session-host-refusal'
import { ensureStructuredAgentSessionHostAfterStartupOpen } from '../../agent-session/installation/structured-agent-session-runtime'
import { hasPersistedStructuredAgentSessionStore } from '../../agent-session/records/agent-session-record-store-slot'
import type { AgentSessionRecordStoreStartupOpen } from '../../agent-session/records/local-agent-session-record-store-startup-open'

type StructuredSessionStartupHost = {
  ensureSessionHost: Parameters<typeof ensureStructuredAgentSessionHostAfterStartupOpen>[1]
  refreshPtyRecords(): Promise<unknown>
  continueAfterRestoration(restoration: Promise<void>): Promise<void>
  restoreTabs(): Promise<void>
  /** A bot's move that a stop cut goes on with the chat host, also where no chat was ever saved. */
  hasCutBotMove?(): boolean
}

/** Brings saved chats back once per run: their records at startup, then their tabs for whoever asks first. */
export class StructuredSessionStartup {
  private startupOpen: AgentSessionRecordStoreStartupOpen | undefined
  private startupRestore: Promise<void> | null = null
  private tabRestore: Promise<void> | null = null
  private unverifiable = false

  constructor(private readonly host: StructuredSessionStartupHost) {}

  /** No host could say which chats exist although some are saved, so an empty list proves nothing. */
  get inventoryUnverifiable(): boolean {
    return this.unverifiable
  }

  /** Records whether a restore could tell which chats exist; true when it now can and before could not. */
  settleInventory(hasSessionHost: boolean): boolean {
    const wasUnverifiable = this.unverifiable
    // No host means no one can say which chats exist; with none on disk, empty is the answer.
    this.unverifiable = !hasSessionHost && this.hasSavedRecords()
    return wasUnverifiable && !this.unverifiable
  }

  /** The next startup restoration consumes this attempt. */
  useOpen(open: AgentSessionRecordStoreStartupOpen): void {
    this.startupOpen = open
  }

  hasSavedRecords(): boolean {
    return hasPersistedStructuredAgentSessionStore(getProfileUserDataPath())
  }

  restoreTabs(): Promise<void> {
    this.tabRestore ??= this.host.restoreTabs().then(
      () => {
        // Only host answers finalize restoration; without one, retry so journals opened later can publish.
        if (this.unverifiable || !getStructuredAgentSessionHost()) {
          this.tabRestore = null
        }
      },
      (error) => {
        this.tabRestore = null
        throw error
      }
    )
    return this.tabRestore
  }

  prepare(): Promise<void> {
    this.startupRestore ??= this.host
      .continueAfterRestoration(this.prepareOnce())
      .catch((error) => {
        this.startupRestore = null
        throw error
      })
    return this.startupRestore
  }

  private async prepareOnce(): Promise<void> {
    const startup = this.startupOpen
    this.startupOpen = undefined
    const hasCutMove = this.host.hasCutBotMove?.() === true
    if (!startup && !hasCutMove && !this.hasSavedRecords()) {
      return
    }
    const opened = startup?.opened.then((hasRecords) => hasRecords || hasCutMove)
    // Load durable agent records before reconciling daemon inventory; refused hosts block only structured requests, not app startup.
    // This startup's refused open is its answer; a later chat request retries the install.
    const restored = await ensureStructuredAgentSessionHostUnlessRefused(() =>
      ensureStructuredAgentSessionHostAfterStartupOpen(opened, (request) =>
        this.host.ensureSessionHost(request)
      )
    )
    if (restored !== false) {
      await this.host.refreshPtyRecords()
      await getStructuredAgentSessionHost()?.reconcileRestartLeases()
    }
  }
}
