import { defineFixture } from '../../../component-fixtures/component-fixture'
import { AutomationExtraAgentArgsField } from './AutomationExtraAgentArgsField'
import type { AutomationDraft } from './AutomationEditorDialog'

const LONG_PATH =
  '/home/dev/workspaces/acme_platform/services/billing_reconciliation_worker/packages/ledger_snapshots/prompts/nightly_triage'

const DRAFT: AutomationDraft = {
  name: 'Nightly triage',
  prompt: 'Triage new issues',
  agentId: 'claude',
  surface: 'terminal',
  extraAgentArgs: `--add-dir ../shared ${LONG_PATH}`,
  projectId: 'repo-1',
  workspaceMode: 'existing',
  workspaceId: '',
  baseBranch: 'main',
  reuseSession: false,
  precheckCommand: '',
  precheckTimeoutSeconds: '',
  preset: 'daily',
  time: '09:00',
  dayOfWeek: '1',
  customSchedule: '',
  savedSchedule: null,
  missedRunGraceMinutes: '',
  scheduleWarning: null,
  bot: null
}

// The error quoting a rejected path wraps inside the editor's settings sidebar.
export const longPathArgError = defineFixture({
  width: 280,
  render: () => <AutomationExtraAgentArgsField draft={DRAFT} onDraftChange={() => {}} />
})
