import { useAppStore } from '@/store'
import { defineFixture, type ComponentFixture } from '@/component-fixtures/component-fixture'
import { fixtureCos } from '@/component-fixtures/fixture-bot-panel'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { Toaster } from '@/components/ui/sonner'
import { WorkerActivityRow } from '../WorkerActivityRow'
import { openOrchestrationWorker } from '@/lib/open-orchestration-worker'
import { BotItemLinks } from './BotItemLinks'
import { BotItemLinkChips } from './BotItemLinkChips'
import type { BotItemLinkView } from '../../../../../shared/bots/bot-items'

const ENV = 'worker-fixture-server'
const WORKSPACE = 'folder:worker-fixture'
const TITLE = 'Same worker title'
const CURRENT = 'ctx_fixture_current'
const LOCAL = 'ctx_fixture_local'
const STOPPED = ['ctx_fixture_stopped_a', 'ctx_fixture_stopped_b']
const sessionOf = (dispatch: string): string => `session_${dispatch}`
type Mode = 'baseline' | 'unknown' | 'offline' | 'forbidden' | 'unpaired' | 'missing' | 'inventory'
type Surface = 'list' | 'chips' | 'recorded'
type Call = { host: string; method: string; address?: string }
const calls: Call[] = []
const addressOf = (params: unknown): string | undefined =>
  params && typeof params === 'object' && 'address' in params && typeof params.address === 'string'
    ? params.address
    : undefined
const link = (ref: string, state: 'working' | 'stopped'): BotItemLinkView => ({
  kind: 'dispatch',
  ref,
  latest: null,
  title: TITLE,
  state,
  host: ref === LOCAL ? null : 'Fixture server',
  ...(ref === LOCAL ? {} : { hostEnvironmentId: ENV }),
  startedAt: Date.now() - 60_000,
  settledAt: state === 'working' ? null : Date.now() - 30_000,
  report: null,
  pr: null
})
const links = [
  link(STOPPED[0], 'stopped'),
  link(STOPPED[1], 'stopped'),
  link(CURRENT, 'working'),
  link(LOCAL, 'working')
]

function Probe({ surface }: { surface: Surface }): React.JSX.Element {
  const tab = useAppStore((state) => state.getActiveTab(WORKSPACE))
  const host = useAppStore((state) => state.activeWorkspaceExecutionHostId)
  const Links = surface === 'list' ? BotItemLinks : BotItemLinkChips
  return (
    <div className="p-4">
      {surface === 'recorded' ? (
        <WorkerActivityRow
          dispatchId={CURRENT}
          title={TITLE}
          dot="working"
          running
          coordinator="Home Chat"
          workspaceId={WORKSPACE}
          worker={null}
          canStop={false}
          target={{ kind: 'local' }}
          onOpen={() =>
            openOrchestrationWorker(
              {
                dispatchId: CURRENT,
                title: TITLE,
                worktreeId: WORKSPACE,
                chatSessionId: sessionOf(CURRENT),
                host: 'remote',
                hostEnvironmentId: ENV
              },
              { kind: 'local' }
            )
          }
        />
      ) : (
        <Links bot={fixtureCos} chat="Home Chat" links={links} />
      )}
      <output className="mt-4 block text-xs" data-worker-navigation>
        {tab?.entityId} / {tab?.executionHostId} / shown on {host ?? 'local'}
      </output>
      <Toaster />
    </div>
  )
}

function navigation(surface: Surface, mode: Mode, dispatch = CURRENT): ComponentFixture {
  const host = dispatch === LOCAL ? 'local' : `runtime:${ENV}`
  const fails = ['offline', 'forbidden', 'unpaired', 'missing'].includes(mode)
  return defineFixture({
    width: 720,
    setup: () => {
      calls.length = 0
      const state = useAppStore.getState()
      state.setRuntimeEnvironments(
        mode === 'unpaired'
          ? []
          : [publicRuntimeEnvironment({ id: ENV, name: 'Fixture server', pairingRevision: 1 })]
      )
      useAppStore.setState({
        activeView: 'terminal',
        activeWorktreeId: WORKSPACE,
        activeWorkspaceExecutionHostId: 'local',
        folderWorkspaces: (['local', `runtime:${ENV}`] as const).map((executionHostId) =>
          makeFolderWorkspace({
            id: 'worker-fixture',
            name: TITLE,
            executionHostId,
            folderPath: '/fixture/work'
          })
        )
      })
      for (const ref of [CURRENT, ...STOPPED]) {
        if (mode !== 'inventory') {
          state.createUnifiedTab(WORKSPACE, 'agent-session', {
            entityId: sessionOf(ref),
            label: TITLE,
            activate: false,
            executionHostId: `runtime:${ENV}`
          })
        }
      }
      state.createUnifiedTab(WORKSPACE, 'agent-session', {
        entityId: sessionOf(LOCAL),
        label: TITLE,
        activate: true,
        executionHostId: 'local'
      })
      const local = window.api.runtime.call
      window.api.runtime.call = async (args) => {
        const address = addressOf(args.params)
        calls.push({ host: 'local', method: args.method, address })
        if (args.method.startsWith('orchestration.party')) {
          return {
            id: 'fixture-local',
            ok: true,
            _meta: { runtimeId: 'fixture-local' },
            result:
              address === `dispatch:${LOCAL}`
                ? { location: { kind: 'chat', sessionId: sessionOf(LOCAL), worktreeId: WORKSPACE } }
                : { location: null, ...(mode === 'baseline' ? { pairedServer: ENV } : {}) }
          }
        }
        return local(args)
      }
      window.api.runtimeEnvironments.call = async ({ method, params }) => {
        const address = addressOf(params)
        calls.push({ host: ENV, method, address })
        if (method === 'status.get') {
          return createCompatibleRuntimeStatusResponse(ENV)
        }
        if (mode === 'offline' || mode === 'forbidden') {
          return {
            id: 'fixture-refusal',
            ok: false,
            error: {
              code: mode === 'offline' ? 'runtime_unavailable' : 'forbidden',
              message: 'Fixture refusal'
            }
          }
        }
        if (method.startsWith('orchestration.party')) {
          return {
            id: 'fixture-party',
            ok: true,
            _meta: { runtimeId: ENV },
            result:
              mode === 'missing'
                ? { location: null }
                : {
                    location: {
                      kind: 'chat',
                      sessionId: sessionOf(address?.slice(9) ?? ''),
                      worktreeId: WORKSPACE
                    }
                  }
          }
        }
        if (method === 'session.tabs.list') {
          return {
            id: 'fixture-tabs',
            ok: true,
            _meta: { runtimeId: ENV },
            result: {
              worktree: WORKSPACE,
              publicationEpoch: 'fixture-epoch',
              snapshotVersion: 1,
              activeGroupId: null,
              activeTabId: null,
              activeTabType: 'agent-session',
              tabs: [CURRENT, ...STOPPED].map((ref) => ({
                type: 'agent-session',
                id: `host-${ref}`,
                title: TITLE,
                sessionId: sessionOf(ref),
                agent: 'codex',
                isActive: false
              }))
            }
          }
        }
        return { id: 'fixture', ok: true, _meta: { runtimeId: ENV }, result: {} }
      }
    },
    render: () => <Probe surface={surface} />,
    interact: async (frame) => {
      const rows = [...frame.querySelectorAll<HTMLButtonElement>('button')].filter((row) =>
        row.textContent?.includes(TITLE)
      )
      const order =
        surface === 'recorded'
          ? [CURRENT]
          : surface === 'list'
            ? [...STOPPED, CURRENT, LOCAL]
            : [CURRENT, LOCAL, ...STOPPED]
      if (rows.length !== order.length) {
        throw new Error(`Expected ${order.length} worker links, got ${rows.length}`)
      }
      rows[order.indexOf(dispatch)].click()
      for (let i = 0; i < 100; i++) {
        await new Promise((resolve) => setTimeout(resolve, 50))
        const state = useAppStore.getState()
        const tab = state.getActiveTab(WORKSPACE)
        const noticed = document.querySelector('[data-sonner-toast]')?.textContent
        if (!fails && noticed) {
          throw new Error(`Worker open refused: ${noticed}; ${JSON.stringify(calls)}`)
        }
        const selected =
          tab?.entityId === sessionOf(dispatch) &&
          tab.executionHostId === host &&
          state.activeWorkspaceExecutionHostId === host
        if (fails ? Boolean(noticed) : selected) {
          if (fails && (tab?.entityId !== sessionOf(LOCAL) || tab.executionHostId !== 'local')) {
            throw new Error('A refused open selected another session')
          }
          const lookups = calls.filter((call) => call.method.startsWith('orchestration.party'))
          if (lookups.length === 0) {
            throw new Error('The worker click performed no lookup')
          }
          if (lookups.some((call) => call.address !== `dispatch:${dispatch}`)) {
            throw new Error('Another dispatch was looked up')
          }
          if (calls.some((call) => call.method.startsWith('terminal.'))) {
            throw new Error('A chat used terminal navigation')
          }
          if (mode === 'unpaired' && calls.some((call) => call.host !== 'local')) {
            throw new Error('An unpaired server was called')
          }
          frame.querySelector('output')?.setAttribute('data-verified', 'true')
          if (noticed) {
            frame.querySelector('output')?.append(` / ${noticed}`)
          }
          return
        }
      }
      throw new Error(
        `Home click did not settle: ${JSON.stringify(calls)}; notice: ${document.querySelector('[data-sonner-toast]')?.textContent}`
      )
    }
  })
}

export const pairedWorker = navigation('list', 'baseline')
export const unknownSender = navigation('list', 'unknown')
export const currentChip = navigation('chips', 'unknown')
export const stoppedAttempt = navigation('list', 'unknown', STOPPED[0])
export const stoppedChip = navigation('chips', 'unknown', STOPPED[1])
export const localTwin = navigation('list', 'unknown', LOCAL)
export const lateInventory = navigation('list', 'inventory')
export const recordedRemoteChat = navigation('recorded', 'unknown')
export const offline = navigation('list', 'offline')
export const forbidden = navigation('list', 'forbidden')
export const unpaired = navigation('list', 'unpaired')
export const missing = navigation('list', 'missing')
