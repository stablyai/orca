import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import type { AutomationAuthorityRef } from '#shared/automations/ownership/automation-owner-ref'
import type { Worktree } from '#shared/worktree/types'
import { makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { useAppStore } from '@/store/index'
import { AutomationRunHistory } from './AutomationRunHistory'
import { resolveAutomationRunTarget } from './automation-run-open-target'
import { getAutomationRunDisplayWorktree } from './automation-run-workspace-display'
import { makeAutomation, makeRun } from '../automations-page-fixtures'

const NOW = Date.UTC(2026, 10, 20, 19, 0)
const HOUR = 60 * 60 * 1000
const PAIRED_ENVIRONMENT_ID = 'sample-runtime'
const PAIRED_AUTHORITY: AutomationAuthorityRef = {
  kind: 'runtime',
  environmentId: PAIRED_ENVIRONMENT_ID,
  pairingRevision: 1
}

const automation = makeAutomation({ name: 'Nightly triage', agentId: 'codex' })

const pairedRunOf = (runNumber: number, run: Partial<AutomationRun>): AutomationRun => {
  const at = NOW + runNumber * HOUR
  return makeRun({
    id: `run-${runNumber}`,
    runNumber,
    scheduledFor: at,
    startedAt: at,
    dispatchedAt: at,
    createdAt: at,
    workspaceId: 'sample-repo::/sample/workspace',
    terminalPaneKey: makePaneKey('sample-run', '00000000-0000-4000-8000-000000000001'),
    terminalPtyId: 'sample-pty',
    ...run
  })
}

// Newest first, before this client loads the paired catalog: openable, not openable.
const runs = [
  pairedRunOf(2, { workspaceDisplayName: 'Quartz Lab - Watch (nightly flaky-test sweep on main)' }),
  pairedRunOf(1, { workspaceDisplayName: 'Docs cleanup', terminalPtyId: null })
]

export const pairedOwnerOnly = defineFixture({
  width: 1000,
  store: {
    runtimeEnvironments: [
      {
        id: PAIRED_ENVIRONMENT_ID,
        name: 'Preview box',
        createdAt: 1,
        updatedAt: 1,
        lastUsedAt: null,
        runtimeId: PAIRED_ENVIRONMENT_ID,
        preferredEndpointId: 'preview',
        endpoints: []
      }
    ]
  },
  render: () => (
    <div className="h-[320px] bg-background text-foreground">
      <AutomationRunHistory
        runs={runs}
        automationId={automation.id}
        worktreeMap={
          new Map(
            runs.flatMap((run): [string, Pick<Worktree, 'displayName'>][] => {
              const worktree = getAutomationRunDisplayWorktree(
                run,
                resolveAutomationRunTarget(useAppStore.getState(), run, PAIRED_AUTHORITY)
              )
              return worktree ? [[run.id, worktree]] : []
            })
          )
        }
        onOpenRun={() => console.info('[fixture] open run')}
      />
    </div>
  )
})
