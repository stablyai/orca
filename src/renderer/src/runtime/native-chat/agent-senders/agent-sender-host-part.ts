import {
  HostPartDraft as SharedHostPartDraft,
  merge,
  paneId,
  wholeHostRowsFor,
  type HostPart as SharedHostPart,
  type LocatedRows as SharedLocatedRows
} from '../../../../../shared/orchestration/mailbox/agent-sender-host-part'
import type { LocatedAgentSender } from './agent-sender-index'

export type LocatedRows = SharedLocatedRows<LocatedAgentSender>
export type HostPart = SharedHostPart<LocatedAgentSender>
export class HostPartDraft extends SharedHostPartDraft<LocatedAgentSender> {}
export { merge, paneId, wholeHostRowsFor }
