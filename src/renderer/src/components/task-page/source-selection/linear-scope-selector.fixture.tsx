import { useState } from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { LinearTeam, LinearWorkspace } from '../../../../../shared/linear/workspace-types'
import { LinearScopeSelector } from './linear-scope-selector'

const workspace: LinearWorkspace = {
  id: 'sample-workspace',
  organizationId: 'sample-org',
  organizationName: 'Sample Studio',
  displayName: 'Sample Studio',
  email: null
}
const teams: LinearTeam[] = [
  { id: 'design', name: 'Design', key: 'DES' },
  { id: 'mobile', name: 'Mobile', key: 'MOB' },
  { id: 'platform', name: 'Platform', key: 'PLT' },
  { id: 'support', name: 'Support', key: 'SUP' }
]

function StatefulSelector(): React.JSX.Element {
  const [selected, setSelected] = useState<ReadonlySet<string>>(
    () => new Set(teams.map((team) => team.id))
  )
  const [saved, setSaved] = useState<string[] | null>(null)
  return (
    <div className="flex h-80 justify-end bg-background p-3" data-saved={JSON.stringify(saved)}>
      <LinearScopeSelector
        workspaces={[workspace]}
        selectedWorkspaceId={workspace.id}
        teams={teams}
        selectedTeamIds={selected}
        teamSelectionIsStickyAll={saved === null}
        onWorkspaceChange={() => {}}
        onTeamSelectionChange={(next, persisted) => {
          setSelected(next)
          setSaved(persisted)
        }}
        onAddTeamAccess={() => {}}
      />
    </div>
  )
}

async function clickThrough(frame: HTMLElement, optionLabels: string[]): Promise<void> {
  const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 150))
  frame.querySelector<HTMLElement>('[role="combobox"]')?.click()
  await settle()
  for (const label of optionLabels) {
    const options = frame.ownerDocument.querySelectorAll<HTMLElement>('[cmdk-item]')
    ;[...options].find((option) => option.textContent?.startsWith(label))?.click()
    await settle()
  }
}

export const allTeams = defineFixture({
  width: 440,
  render: () => <StatefulSelector />,
  interact: (frame) => clickThrough(frame, [])
})
/** Clicking the checked "All teams" clears the list so one team can be picked. */
export const clickedAllTeams = defineFixture({
  width: 440,
  render: () => <StatefulSelector />,
  interact: (frame) => clickThrough(frame, ['All teams'])
})
export const clickedAllTeamsThenOne = defineFixture({
  width: 440,
  render: () => <StatefulSelector />,
  interact: (frame) => clickThrough(frame, ['All teams', 'Platform'])
})
