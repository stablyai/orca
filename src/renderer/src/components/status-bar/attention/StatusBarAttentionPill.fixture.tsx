import { useState } from 'react'
import type React from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { useTranslate } from '@/i18n/use-translate'
import type { AppState } from '@/store/types'
import type { AgentCliUpdateGroup } from '../updates/AgentCliUpdateList'
import { EMPTY_RESUME_HOST, type ResumeHostSummary } from './attention-summary'
import {
  agentCliUpdatesFact,
  appUpdateRowNotice,
  serverUpdatesNotice,
  skillUpdateNotice,
  type AttentionUpdateNotice
} from './attention-update-notices'
import type { AttentionHostRow } from './StatusBarAttentionPopover'
import {
  StatusBarAttentionPillPresenter,
  type StatusBarAttentionHandlers,
  type StatusBarAttentionInput
} from './StatusBarAttentionPill'

// Invented computers and agents only.
const host = (
  key: string,
  name: string | null,
  summary: Partial<ResumeHostSummary>
): AttentionHostRow => ({
  key,
  name,
  summary: { ...EMPTY_RESUME_HOST, ...summary },
  revision: 'fixture'
})
const ids = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, i) => `${prefix}${i}`)

const update = (agent: 'claude' | 'codex', installed: string, latest: string, hostKey = '') => ({
  hostKey,
  agent,
  update: {
    agent,
    installedVersion: installed,
    latestVersion: latest,
    command: `${agent} update`,
    runnable: true
  },
  run: null
})
const CLI_GROUPS: AgentCliUpdateGroup[] = [
  { hostKey: '', label: null, rows: [update('claude', '2.1.250', '2.1.327')] }
]
const TWO_CLI_GROUPS: AgentCliUpdateGroup[] = [
  {
    hostKey: '',
    label: null,
    rows: [update('claude', '2.1.250', '2.1.327'), update('codex', '0.140.0', '0.170.0')]
  }
]
const FAILED_RUN = {
  phase: 'failed' as const,
  output:
    'npm ERR! code EACCES\nnpm ERR! permission denied while writing the example package folder',
  command: 'claude update',
  finishedAt: 1
}
const FAILED_CLI_GROUPS: AgentCliUpdateGroup[] = [
  {
    hostKey: '',
    label: null,
    rows: [{ ...update('claude', '2.1.250', '2.1.327'), run: FAILED_RUN }]
  }
]
// Two computers: a failed run with verbose output, a CLI that can only be updated by hand, and the
// same CLI on both.
const MULTI_HOST_CLI_GROUPS: AgentCliUpdateGroup[] = [
  {
    hostKey: '',
    // The real hook names this computer once another host is listed.
    label: 'This computer',
    rows: [{ ...update('claude', '2.1.250', '2.1.327'), run: FAILED_RUN }]
  },
  {
    hostKey: 'env-build',
    label: 'build-box-upstairs-office-render-node-2-with-a-very-long-unbroken-name',
    rows: [
      {
        ...update('codex', '0.140.0', '0.170.0', 'env-build'),
        update: {
          ...update('codex', '0.140.0', '0.170.0').update,
          runnable: false
        }
      },
      // The same CLI as on this computer, so each Update must name its computer.
      update('claude', '2.1.250', '2.1.327', 'env-build')
    ]
  }
]
const READY: AppState['updateStatus'] = {
  state: 'downloaded',
  version: '1.5.0'
}

type Scenario = {
  hosts: AttentionHostRow[]
  updates: 'all' | 'none' | 'cli' | 'two-clis' | 'failed-cli' | 'multi-host-clis'
  /** Buttons above the bar that clear and republish everything (stale open-state check). */
  toggles?: boolean
  /** Orca's own update beside `updates`; `all` alone shows it ready. */
  app?: AppState['updateStatus']
  servers?: 'failed'
}

// Read back from the page as window.__attentionLog during the interaction check.
const actionLog: string[] = []
function log(entry: string): void {
  actionLog.push(entry)
  console.info(`[attention-fixture] ${entry}`)
}
// An invented computer whose occurrence is mid-dismissal, so it refuses Resume and Retry.
const BUSY_KEY = 'env-busy'
const handlersFor = (hosts: readonly AttentionHostRow[]): StatusBarAttentionHandlers => ({
  onOpen: () => log('open popover'),
  onShowHost: (key) => log(`show ${key}`),
  onResumeHost: (key) => {
    log(`resume ${key}`)
    return key === BUSY_KEY ? 'busy' : 'accepted'
  },
  onRetryHost: (key) => {
    log(`retry ${key}`)
    return key === BUSY_KEY ? 'busy' : 'accepted'
  },
  onResumeAll: () => {
    log('resume all')
    return hosts
      .filter((host) => host.summary.pendingIds.length > 0)
      .map((host) => ({ key: host.key, admission: host.key === BUSY_KEY ? 'busy' : 'accepted' }))
  },
  onOpenUpdate: (id) => log(`open ${id}`),
  onUpdateCli: (row) => log(`update cli ${row.hostKey || 'local'}:${row.agent}`),
  onUpdateAllClis: () => log('update all clis'),
  onRetryFailedClis: () => log('retry failed clis')
})

function Bar({ hosts, updates, toggles, app, servers }: Scenario): React.JSX.Element {
  const t = useTranslate()
  const [cleared, setCleared] = useState(false)
  const cliGroups = {
    all: CLI_GROUPS,
    cli: CLI_GROUPS,
    none: [],
    'two-clis': TWO_CLI_GROUPS,
    'failed-cli': FAILED_CLI_GROUPS,
    'multi-host-clis': MULTI_HOST_CLI_GROUPS
  }[updates]
  const all = updates === 'all'
  const notices = [
    app || all ? appUpdateRowNotice(app ?? READY, null, null, false, t) : null,
    servers
      ? serverUpdatesNotice([{ phase: 'failed' }], false, t)
      : all
        ? serverUpdatesNotice(
            [{ phase: 'updated' }, { phase: 'downloading' }, { phase: 'queued' }],
            true,
            t
          )
        : null,
    all || (servers && hosts.length > 0)
      ? skillUpdateNotice(
          { state: 'error', targetKey: 'local', names: ['example'], finishedAt: 1, message: 'x' },
          t
        )
      : null
  ].filter((notice): notice is AttentionUpdateNotice => notice !== null)
  const input: StatusBarAttentionInput = cleared
    ? { hosts: [], notices: [], cliGroups: [], cliFact: null }
    : {
        hosts,
        notices,
        cliGroups,
        cliFact: agentCliUpdatesFact(cliGroups.flatMap((group) => group.rows))
      }
  return (
    <div className="flex h-[30rem] flex-col justify-end bg-background">
      {toggles ? (
        <div className="mb-auto flex gap-2 p-2 text-xs">
          <button type="button" data-fixture-clear="" onClick={() => setCleared(true)}>
            Clear
          </button>
          <button type="button" data-fixture-republish="" onClick={() => setCleared(false)}>
            Republish
          </button>
        </div>
      ) : null}
      {/* A status bar row at the narrowest window: a quiet stand-in for the usage meters. */}
      <div
        data-orca-status-bar=""
        className="relative flex h-6 min-h-[24px] items-center gap-4 overflow-clip bg-background px-3.5 text-xs whitespace-nowrap"
      >
        <div className="flex min-w-0 flex-1 items-center gap-3 text-muted-foreground">
          <span>Used</span>
          <span className="tabular-nums text-foreground">34%</span>
          <span className="tabular-nums text-foreground">20%</span>
        </div>
        <StatusBarAttentionPillPresenter input={input} handlers={handlersFor(input.hosts)} />
      </div>
    </div>
  )
}

function scenario(value: Scenario, width = 600) {
  return defineFixture({
    width,
    setup: () => Reflect.set(window, '__attentionLog', actionLog),
    store: value.app && { updateStatus: value.app },
    interact: (frame) =>
      value.toggles
        ? undefined
        : frame.querySelector<HTMLElement>('[data-status-bar-attention]')?.click(),
    render: () => <Bar {...value} />
  })
}

export const resumeOneComputer = scenario({
  hosts: [host('local', null, { pendingIds: ids('l', 5) })],
  updates: 'none'
})

export const twoComputers = scenario({
  hosts: [
    host('env-studio', 'studio-mac', { pendingIds: ids('s', 2) }),
    host('env-build', 'build-box', { pendingIds: ids('b', 5) })
  ],
  updates: 'none'
})

export const worstCase = scenario({
  hosts: [
    host('local', null, { pendingIds: ids('l', 3) }),
    host('env-long', 'studio-mac-upstairs-office-render-node-2', {
      pendingIds: ids('s', 2)
    }),
    host('env-build', 'build-box', {
      running: { done: 2, total: 5 },
      failureIds: ['f1'],
      retryIds: ['f1']
    })
  ],
  updates: 'all'
})

export const busyHost = scenario({
  hosts: [
    host('local', null, { pendingIds: ids('l', 2) }),
    host(BUSY_KEY, 'build-box', {
      pendingIds: ids('b', 3),
      failureIds: ['f1'],
      retryIds: ['f1']
    })
  ],
  updates: 'none'
})

export const oneFailedUpdate = scenario({ hosts: [], updates: 'failed-cli' })

export const multiHostClis = scenario(
  {
    hosts: [
      host('env-build', 'build-box', {
        failureIds: ['f1', 'f2'],
        retryIds: ['f1']
      })
    ],
    updates: 'multi-host-clis'
  },
  320
)

export const unconfirmedOnly = scenario({
  hosts: [
    host('env-build', 'build-box', {
      failureIds: ['f1', 'f2'],
      unconfirmed: true
    })
  ],
  updates: 'none'
})

export const updatesOnly = scenario({ hosts: [], updates: 'all' })

export const oneCliUpdate = scenario({ hosts: [], updates: 'cli' })

export const twoCliUpdates = scenario({ hosts: [], updates: 'two-clis' })

export const staleOpenCheck = scenario({
  hosts: [],
  updates: 'cli',
  toggles: true
})

export const calm = scenario({ hosts: [], updates: 'none' })

const DOWNLOAD_FAILED: AppState['updateStatus'] = {
  state: 'error',
  message: 'net::ERR_CONNECTION_RESET',
  failurePhase: 'download',
  version: '1.4.321'
}
const DOWNLOADING: AppState['updateStatus'] = {
  state: 'downloading',
  version: '1.4.321',
  percent: 42
}

export const appFailed = scenario({ hosts: [], updates: 'none', app: DOWNLOAD_FAILED })

export const appDownloading = scenario({ hosts: [], updates: 'none', app: DOWNLOADING })

export const appFailedWithOthers = scenario({
  hosts: [],
  updates: 'cli',
  app: DOWNLOAD_FAILED,
  servers: 'failed'
})

export const appFailedWithEverything = scenario({
  hosts: [host('local', null, { pendingIds: ids('l', 3) })],
  updates: 'two-clis',
  app: DOWNLOAD_FAILED,
  servers: 'failed'
})
