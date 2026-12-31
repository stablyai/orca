import type { PtyManagementSession } from '../../../../../../preload/api/terminal/pty-management-api'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { ManageSessionKillDialog } from './ManageSessionKillDialog'
import { ManageSessionsTable } from './ManageSessionsTable'

const DAY_MS = 86_400_000

function session(folder: string, protocolVersion: number): PtyManagementSession {
  return {
    sessionId: `/work/${folder}@@${protocolVersion}f3a`,
    state: 'running',
    shellState: 'ready',
    isAlive: true,
    pid: 100,
    cwd: `/work/${folder}`,
    cols: 80,
    rows: 24,
    createdAt: 0,
    protocolVersion
  }
}

const sessions = [
  session('checkout-api', 75),
  session('billing-worker', 71),
  session('docs-site', 18)
]

const table = (listed: PtyManagementSession[]): React.JSX.Element => (
  <ManageSessionsTable
    sessions={listed}
    olderHosts={[
      { protocolVersion: 71, uptimeMs: 5 * DAY_MS },
      { protocolVersion: 18, uptimeMs: null }
    ]}
    hasLoadedOnce
    sessionCount={listed.length}
    isBusy={false}
    isRefreshing={false}
    daemonBusyKind={null}
    ptyIdToTabId={new Map()}
    onRefresh={() => {}}
    onKillAll={() => {}}
    onRestartDaemon={() => {}}
    onNavigate={() => {}}
    onRequestKill={() => {}}
  />
)

export const olderHosts = defineFixture({ width: 680, render: () => table(sessions) })

export const currentHostOnly = defineFixture({
  width: 680,
  render: () => table(sessions.slice(0, 1))
})

export const stopOlderHostsDialog = defineFixture({
  width: 680,
  render: () => (
    <ManageSessionKillDialog
      pending={{ scope: 'olderHosts', sessions: sessions.slice(1) }}
      isBusy={false}
      onCancel={() => {}}
      onConfirm={() => {}}
    />
  )
})
