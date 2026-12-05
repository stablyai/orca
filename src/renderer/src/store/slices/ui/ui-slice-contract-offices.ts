import type { UiViewHistory } from './ui-slice-contract-core'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type { OfficeSettings } from '../../../../../shared/offices/office-edits'
import type {
  Office,
  OfficeBotMode,
  OfficeSession
} from '../../../../../shared/offices/office-record'

export type UISliceOffices = {
  /** Offices on this device: agents that take work from one chat into a chosen workspace. */
  offices: Office[]
  /** Session-only: the office the Office page shows. */
  activeOfficeId: string | null
  /** Session-only: the New office dialog (officeId null) or an office's settings. */
  officeDialog: { officeId: string | null } | null
  setOfficeDialog: (dialog: { officeId: string | null } | null) => void
  /** Where closing the Office page returns to. */
  previousViewBeforeOffice: Exclude<UiViewHistory, 'office'>
  openOffice: (officeId: string) => void
  closeOfficePage: () => void
  /** Returns the new office's id, or null when its settings or the limit reject it. */
  createOffice: (settings: OfficeSettings) => string | null
  updateOffice: (officeId: string, settings: OfficeSettings) => void
  deleteOffice: (officeId: string) => void
  /** Puts a just-deleted office back, posts and all. */
  restoreOffice: (office: Office) => void
  setOfficeMemberEnabled: (officeId: string, agent: TuiAgent, enabled: boolean) => void
  setOfficeBotMode: (officeId: string, mode: OfficeBotMode) => void
  /** Returns the post's id, or null for an empty post. */
  addOfficePost: (officeId: string, text: string) => string | null
  addOfficePostSession: (officeId: string, postId: string, session: OfficeSession) => void
}
