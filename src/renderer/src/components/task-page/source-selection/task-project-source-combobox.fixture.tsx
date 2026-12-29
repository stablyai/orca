import { useState } from 'react'
import { defineFixture } from '@/component-fixtures/component-fixture'
import type { Repo } from '#shared/repository/repo-types'
import { getTaskProjectPickerGroups } from '#shared/work-items/task-repo-selection'
import TaskProjectSourceCombobox from './task-project-source-combobox'

function repo(owner: string, name: string, badgeColor: string): Repo {
  return {
    id: `${owner}-${name}`,
    path: `/Users/dev/${owner}/${name}`,
    displayName: name,
    badgeColor,
    addedAt: 0,
    upstream: { owner, repo: name }
  }
}

const repos = [
  repo('acme', 'web', '#3b82f6'),
  repo('acme', 'api', '#22c55e'),
  repo('acme', 'mobile', '#f97316'),
  repo('globex', 'storefront', '#a855f7'),
  repo('globex', 'billing', '#ef4444')
]

function Picker({ initial }: { initial: readonly Repo[] }): React.JSX.Element {
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set(initial.map((r) => r.id)))
  return (
    <TaskProjectSourceCombobox
      groups={getTaskProjectPickerGroups(repos, selected)}
      selected={selected}
      onChange={setSelected}
      onSelectAll={() => setSelected(new Set(repos.map((r) => r.id)))}
      triggerClassName="h-7"
    />
  )
}

function openPicker(frame: HTMLElement): void {
  frame.querySelector<HTMLElement>('[role="combobox"]')?.click()
}

export const organizations = defineFixture({
  width: 220,
  render: () => <Picker initial={repos} />,
  interact: openPicker
})

export const organizationSelected = defineFixture({
  width: 220,
  render: () => <Picker initial={repos.filter((r) => r.upstream?.owner === 'globex')} />,
  interact: openPicker
})
