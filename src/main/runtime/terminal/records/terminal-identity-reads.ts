import {
  TerminalIdentityRawInputs,
  TerminalIdentityReadContext
} from '../query/terminal-identity-read-context'
import type { TerminalIdentitySource } from '../identity/terminal-identity-source'
import { captureMainSurfacesPtysForPane } from '../surface/main-terminal-surfaces'
import type { PaneTerminals } from './pane-terminals'
import type { TerminalRecordsDeps } from './terminal-records-contract'

/** Opens a read of many terminals that captures the records once instead of asking per terminal. */
export class TerminalIdentityReads {
  constructor(
    private readonly deps: Pick<TerminalRecordsDeps, 'host' | 'orchestration'>,
    private readonly identity: TerminalIdentitySource,
    private readonly panes: PaneTerminals
  ) {}

  rawInputs(): TerminalIdentityRawInputs {
    return new TerminalIdentityRawInputs(this.sources())
  }

  open(inputs?: TerminalIdentityRawInputs): TerminalIdentityReadContext {
    return new TerminalIdentityReadContext(this.sources(), inputs)
  }

  private sources() {
    return {
      handles: this.identity.handles,
      sshTerminals: this.deps.orchestration.orchestrationSshAttachments.terminals,
      reverse: this.identity.reverse,
      leaves: this.identity.leaves,
      ptys: this.identity.ptys,
      capturePaneOf: () => this.panes.captureReader(),
      leavesForId: (id: string) => this.identity.paneCandidates.leavesForId(id),
      capturePtysForPane: () => captureMainSurfacesPtysForPane(this.deps.host.service)
    }
  }
}
