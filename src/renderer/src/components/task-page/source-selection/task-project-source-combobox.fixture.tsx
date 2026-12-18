import { useState } from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { getTaskProjectPickerGroups } from '../../../../../shared/work-items/task-repo-selection'
import type { Repo } from '../../../../../shared/repository/repo-types'
import TaskProjectSourceCombobox from './task-project-source-combobox'

// Synthetic data only: invented projects and paths.
const repos: Repo[] = [
  {
    id: 'fixture-app',
    path: '/fixture/sample-app',
    displayName: 'sample-app',
    badgeColor: '#2563eb',
    addedAt: 0
  },
  {
    id: 'fixture-infra',
    path: '/fixture/sample-infra',
    displayName: 'sample-infra',
    badgeColor: '#16a34a',
    addedAt: 0
  }
]

function Picker({ allOfGitHub }: { allOfGitHub: boolean }): React.JSX.Element {
  const [selected, setSelected] = useState<ReadonlySet<string>>(
    new Set(repos.map((repo) => repo.id))
  )
  const [scopeSelected, setScopeSelected] = useState(allOfGitHub)
  return (
    <div className="h-[260px] bg-background p-3 text-foreground">
      <div className="w-[220px]">
        <TaskProjectSourceCombobox
          groups={getTaskProjectPickerGroups(repos, selected)}
          selected={selected}
          onChange={(next) => {
            setScopeSelected(false)
            setSelected(next)
          }}
          onSelectAll={() => {
            setScopeSelected(false)
            setSelected(new Set(repos.map((repo) => repo.id)))
          }}
          scopeOption={{
            label: 'All of GitHub',
            detail: 'Your pull requests and review requests in any repository',
            selected: scopeSelected,
            onSelect: () => setScopeSelected(true)
          }}
          triggerClassName="h-7"
        />
      </div>
    </div>
  )
}

async function openPicker(frame: HTMLElement): Promise<void> {
  frame.querySelector<HTMLButtonElement>('button[role="combobox"]')?.click()
  await new Promise((resolve) => setTimeout(resolve, 80))
}

export const allOfGitHubSelected = defineFixture({
  width: 420,
  render: () => <Picker allOfGitHub />,
  interact: openPicker
})

export const projectsSelected = defineFixture({
  width: 420,
  render: () => <Picker allOfGitHub={false} />,
  interact: openPicker
})
