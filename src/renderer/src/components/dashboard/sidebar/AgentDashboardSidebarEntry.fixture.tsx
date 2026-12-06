// The Agent Dashboard row with its drawer closed and open; the open row carries the current-view look.
import { defineFixture } from '../../../component-fixtures/component-fixture'
import AgentDashboardSidebarEntry from './AgentDashboardSidebarEntry'

export const closed = defineFixture({
  width: 260,
  render: () => <AgentDashboardSidebarEntry />
})

export const open = defineFixture({
  width: 260,
  store: { agentDashboardDrawerOpen: true },
  render: () => <AgentDashboardSidebarEntry />
})
