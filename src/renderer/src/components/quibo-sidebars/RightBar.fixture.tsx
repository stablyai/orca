import React from 'react'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { ContextSidebar } from './ContextSidebar'
import { RightBar, type RightBarSelection } from './RightBar'

const SELECTION: RightBarSelection = {
  kind: 'Ticket',
  title: 'Add invite flow',
  fields: [
    { label: 'Status', value: 'In review' },
    { label: 'Assignee', value: 'Builder bot' },
    { label: 'Pull request', value: '#42 (CI passing)' },
    { label: 'Cost so far', value: '$3.20' }
  ]
}

function Layout({ selection }: { selection: RightBarSelection | null }): React.JSX.Element {
  return (
    <div className="flex h-[420px] bg-background">
      <ContextSidebar kind="factory" />
      <div className="flex-1 p-4 text-sm text-muted-foreground">Centre screen</div>
      <RightBar selection={selection} />
    </div>
  )
}

export const hidden = defineFixture({
  width: 760,
  render: () => <Layout selection={null} />
})

export const shown = defineFixture({
  width: 760,
  render: () => <Layout selection={SELECTION} />
})
