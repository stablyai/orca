import type { AgentHookEventPayload } from '#shared/agent-hook-listener/listener-event'
import type { HookListenerState } from '#shared/agent-hook-listener/listener-state'
import {
  checkHookOwnerPresence,
  restateHookRoot
} from '#shared/agent-hook-listener/presence/agent-hook-owner-presence'
import type { HookRootEvidenceReader } from '#shared/agent-hook-listener/presence/hook-process-root-evidence'
import type { AgentHookSource } from '#shared/agent-hook-listener/transport/agent-hook-relay'
import type { AgentProcessVerdict } from '#shared/agent-status/process/agent-process-presence'
import { PaneHolds } from '../panes/pane-holds'

/** The ownership preflight HTTP and spool hooks share, before provider folds. */
export class HookOwnerChecks {
  /** Unset in tests and embedders without a process table: every acquisition reads as unknown. */
  private readRootEvidence: HookRootEvidenceReader | undefined
  /** Panes whose owner an undecided hook challenged: until that hook is admitted or refused, the
   *  owner's exit neither answers for the pane nor is forgotten. */
  private readonly undecided = new PaneHolds()

  constructor(
    private readonly state: HookListenerState,
    private readonly host: {
      env: () => string
      statusHooksEnabled: () => boolean
      resolvePaneKey: (paneKey: string) => string
      checkAgentPresence: (paneKey: string) => Promise<AgentProcessVerdict | null>
      apply: (event: AgentHookEventPayload) => void
    }
  ) {}

  setRootEvidenceReader(reader: HookRootEvidenceReader): void {
    this.readRootEvidence = reader
  }

  get readsRootEvidence(): boolean {
    return this.readRootEvidence !== undefined
  }

  isUndecided(paneKey: string): boolean {
    return this.undecided.has(paneKey)
  }

  /** A drain passes the one answer deadline all its records share. */
  check(
    source: AgentHookSource,
    body: unknown,
    answerBy?: number,
    agentTypeOverride?: string
  ): Promise<unknown> | undefined {
    let release: (() => void) | undefined
    const read = this.readRootEvidence
    const pending = checkHookOwnerPresence(
      this.state,
      source,
      body,
      this.host.env(),
      (paneKey) => {
        release = this.undecided.hold(this.host.resolvePaneKey(paneKey))
        return this.host.checkAgentPresence(paneKey)
      },
      read && {
        read,
        answerBy,
        // A late answer re-applies the pane's current row with the authority it settles.
        reconcile: (completion) => {
          const event = this.host.statusHooksEnabled()
            ? restateHookRoot(this.state, completion)
            : undefined
          if (event) {
            this.host.apply(event)
          }
        }
      },
      agentTypeOverride
    )
    // The caller admits or refuses the hook as soon as this settles, with no await in between.
    return pending?.finally(() => release?.())
  }
}
