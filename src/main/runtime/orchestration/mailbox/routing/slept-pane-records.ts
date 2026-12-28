import type { RuntimeStore } from '../../../construction/runtime-store-contract'
import type { SleptMailRecord } from './mail-wake-obligation'
import { SleepingMailRecordIndex } from './sleeping-mail-record-index'
import { SleptPaneHost } from './slept-pane-host'

const NO_RECORDS: Readonly<Record<string, SleptMailRecord>> = Object.freeze({})

/** Every host's saved sleep records, indexed by pane and followed as sessions are written. */
export class SleptPaneRecords {
  readonly index = new SleepingMailRecordIndex()
  private readonly paneHost = new SleptPaneHost(this.index, (repoId) =>
    this.getStore()?.getRepoRegistrations?.(repoId)
  )

  constructor(private readonly getStore: () => RuntimeStore | null) {}

  private readonly recordsOf = (host: string) =>
    this.getStore()?.getWorkspaceSession?.(host)?.sleepingAgentSessionsByPaneKey ?? NO_RECORDS

  private hostIds() {
    return this.getStore()?.getWorkspaceSessionHostIds?.() ?? ['local']
  }

  get(paneKey: string): SleptMailRecord | undefined {
    return this.index.records.get(paneKey)
  }

  load(reindexed: (paneKey: string) => void): void {
    for (const host of this.hostIds()) {
      this.index.refresh(host, this.recordsOf(host), reindexed)
    }
    this.index.finishInitialRead()
  }

  /** `changed` gets each written host's changed panes. */
  watch(reindexed: (paneKey: string) => void, changed: (paneKeys: Set<string>) => void): void {
    this.getStore()?.onWorkspaceSessionWritten?.((hostId) => {
      const written = this.index.sessionWritten(
        hostId,
        () => this.hostIds(),
        this.recordsOf,
        reindexed
      )
      for (const paneKeys of written) {
        changed(paneKeys)
      }
    })
  }

  /** Whether a pane's agent runs on `host`. */
  on(host: string): (paneKey: string) => boolean {
    return this.paneHost.on(host)
  }
}
