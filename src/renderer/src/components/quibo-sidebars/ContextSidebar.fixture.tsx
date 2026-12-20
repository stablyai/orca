import React from 'react'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { ContextSidebar } from './ContextSidebar'
import type { ConnectedAppStatuses } from './context-sidebar-model'

const STATUSES: ConnectedAppStatuses = {
  notion: 'connected',
  github: 'connected',
  slack: 'disconnected'
}

function Frame({ children }: { children: React.ReactNode }): React.JSX.Element {
  return <div className="flex h-[420px] bg-background">{children}</div>
}

export const factory = defineFixture({
  width: 240,
  render: () => (
    <Frame>
      <ContextSidebar kind="factory" statuses={STATUSES} />
    </Frame>
  )
})

export const externalTasks = defineFixture({
  width: 240,
  render: () => (
    <Frame>
      <ContextSidebar kind="tasks" statuses={STATUSES} />
    </Frame>
  )
})

export const automations = defineFixture({
  width: 240,
  render: () => (
    <Frame>
      <ContextSidebar kind="automations" statuses={STATUSES} />
    </Frame>
  )
})

export const more = defineFixture({
  width: 240,
  render: () => (
    <Frame>
      <ContextSidebar
        kind="more"
        activeMoreId="skills"
        statuses={{ ...STATUSES, github: 'attention' }}
      />
    </Frame>
  )
})
