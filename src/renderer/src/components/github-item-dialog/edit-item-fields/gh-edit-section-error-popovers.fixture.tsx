import { defineFixture } from '../../../component-fixtures/component-fixture'
import {
  GHEditSectionAssigneesColumn,
  GHEditSectionAssigneesPill
} from './gh-edit-section-assignees'
import { GHEditSectionLabelsColumn, GHEditSectionLabelsPill } from './gh-edit-section-labels'

const errorState = {
  data: [],
  loading: false,
  error:
    'Access denied: unknown repository path /Users/dev/workspaces/a-very-long-organization-name/an-even-longer-repository-name-without-breaks'
}
const noop = (): void => {}

export const assigneesColumn = defineFixture({
  width: 320,
  render: () => (
    <div className="w-60 bg-background p-4 text-foreground">
      <GHEditSectionAssigneesColumn
        localAssignees={[]}
        repoAssignees={errorState}
        isPending={false}
        popoverOpen
        onPopoverOpenChange={noop}
        onToggle={noop}
      />
    </div>
  )
})

export const labelsColumn = defineFixture({
  width: 320,
  render: () => (
    <div className="w-60 bg-background p-4 text-foreground">
      <GHEditSectionLabelsColumn
        localLabels={[]}
        repoLabels={errorState}
        repositoryLabelsUrl={null}
        isPending={false}
        popoverOpen
        onPopoverOpenChange={noop}
        onToggle={noop}
      />
    </div>
  )
})

export const assigneesPill = defineFixture({
  width: 320,
  render: () => (
    <div className="bg-background p-4 text-foreground">
      <GHEditSectionAssigneesPill
        localAssignees={[]}
        repoAssignees={errorState}
        isPending={false}
        popoverOpen
        onPopoverOpenChange={noop}
        onToggle={noop}
      />
    </div>
  )
})

export const labelsPill = defineFixture({
  width: 320,
  render: () => (
    <div className="bg-background p-4 text-foreground">
      <GHEditSectionLabelsPill
        localLabels={[]}
        repoLabels={errorState}
        repositoryLabelsUrl={null}
        isPending={false}
        popoverOpen
        onPopoverOpenChange={noop}
        onToggle={noop}
      />
    </div>
  )
})
