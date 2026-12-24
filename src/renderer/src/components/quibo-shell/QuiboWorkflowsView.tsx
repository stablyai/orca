import type React from 'react'
import { useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { QuiboOrgSummary } from '../../../../shared/quibo/control-room-types'
import { pipelineComputers } from './quibo-pipeline-computers'
import { QuiboOrgDirectoryPage } from './QuiboOrgDirectoryPage'
import { formatComputerName } from './QuiboTopBar'
import { QuiboWorkflowCanvas } from './QuiboWorkflowCanvas'
import { useQuiboOrgFacts } from './use-quibo-org-facts'
import type { QuiboShellState } from './use-quibo-shell-state'

type WorkflowsState = Pick<QuiboShellState, 'activeComputer' | 'activeOrg' | 'snapshot' | 'fleet'>

function OrgWorkflows({
  state: { activeComputer, snapshot, fleet },
  org
}: {
  state: WorkflowsState
  org: QuiboOrgSummary
}): React.JSX.Element {
  const t = useTranslate()
  const computers = useMemo(
    () => pipelineComputers({ activeComputer, activeOrg: org, snapshot, fleet }),
    [activeComputer, org, snapshot, fleet]
  )
  const entry = computers.find((computer) => computer.state === 'ready') ?? computers[0]
  const { directory } = useQuiboOrgFacts(entry, org.name, true)
  const listed = directory?.status === 'ready' && directory.workflows !== null
  const page = (
    <QuiboOrgDirectoryPage entry={entry} directory={directory} part="workflows">
      {(workflows) => <QuiboWorkflowCanvas workflows={workflows} />}
    </QuiboOrgDirectoryPage>
  )
  return (
    <>
      <header className="border-b border-border px-5 py-4">
        <h1 className="text-lg font-semibold">{t('quibo.shell.nav.workflows', 'Workflows')}</h1>
        <p className="mt-0.5 text-xs text-muted-foreground">
          {`${org.name} · ${formatComputerName(entry.name)} · ${t('quibo.shell.workflows.readOnly', 'Read-only')}`}
        </p>
      </header>
      {listed ? page : <div className="p-5">{page}</div>}
    </>
  )
}

/** The steps every ticket of the organisation goes through, as its engine has them. */
export function QuiboWorkflowsView({ state }: { state: WorkflowsState }): React.JSX.Element {
  const org = state.activeOrg
  return (
    <div
      data-testid="quibo-workflows-view"
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background text-foreground"
    >
      {org ? <OrgWorkflows key={org.name} state={state} org={org} /> : null}
    </div>
  )
}
