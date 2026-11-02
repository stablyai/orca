import { defineFixture } from '../../component-fixtures/component-fixture'
import { TooltipProvider } from '@/components/ui/tooltip'
import { getTaskSourceContextSummary } from './source-selection/task-source-context-summary-by-provider'
import { getSourceOptions } from './task-page-localized-options'
import { TaskPageSourceBar } from './SourceBar'
import type { TaskPageGroups } from './task-page-groups'

// A fork list (Origin selected) whose saved project is the upstream; the summary names the fork.
const fork = { owner: 'long-fork-owner-organization', repo: 'long-repository-name-for-tasks' }

function ForkSourceBar(): React.JSX.Element {
  const sourceOptions = getSourceOptions()
  const fields = {
    providerStatus: { linearConnected: false, jiraConnected: false },
    accountScope: {},
    listOptions: { visibleSourceOptions: sourceOptions },
    sourceState: { taskSource: 'github' },
    availabilityNotices: { taskSourceAvailabilityNoticeByProvider: {} },
    resumeState: {},
    jiraDetail: {},
    jiraLoad: {},
    linearTeamPicker: {},
    linearPresentation: {},
    connectDialogs: {},
    sourceDisplay: {
      taskSourceContextSummary: getTaskSourceContextSummary({
        provider: 'github',
        providerLabel: sourceOptions.find((source) => source.id === 'github')?.label ?? 'GitHub',
        repoContexts: [
          {
            kind: 'task-source',
            provider: 'github',
            projectId: 'project',
            repoId: 'repo',
            hostId: 'local',
            providerIdentity: { provider: 'github', owner: 'upstream-owner', repo: 'project' }
          }
        ],
        repoIdentities: [{ provider: 'github', ...fork }],
        selectedRepoCount: 1
      })
    },
    composerActions: {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SourceBar's render reads only these fields with Linear and Jira disconnected; the rest are event handlers this static fixture never fires.
  const groups = fields as unknown as TaskPageGroups
  return (
    <TooltipProvider>
      <div className="bg-background p-2">
        <TaskPageSourceBar groups={groups} />
      </div>
    </TooltipProvider>
  )
}

export const forkSource = defineFixture({
  width: 1280,
  render: () => <ForkSourceBar />
})
export const forkSourceNarrow = defineFixture({
  width: 720,
  render: () => <ForkSourceBar />
})
