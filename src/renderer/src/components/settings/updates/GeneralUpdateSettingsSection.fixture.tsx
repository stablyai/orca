import { defineFixture, type ComponentFixture } from '../../../component-fixtures/component-fixture'
import { updaterCodedMessage } from '../../../../../shared/updater/updater-failure-copy'
import type { RemoteServerUpdateEntry } from '../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import {
  ORCAD_UPDATE_CHATS_RUNNING_CODE,
  ORCAD_UPDATE_LEGACY_CHATS_CODE,
  orcadUpdateConsent
} from '../../../../../shared/remote-runtime/orcad-lifecycle/orcad-managed-runtime'
import { managedServerOutcomeLabel } from '../runtime-environments/managed-servers/managed-server-copy'
import { useAppStore } from '@/store'
import {
  CARD_340_FRAME,
  CARD_520_FRAME,
  DEV_VERSION,
  NEXT,
  about,
  makeBuilds,
  narrow,
  server,
  stubApi
} from './general-update-settings-test-fixtures'

const DAY_MS = 24 * 60 * 60 * 1000
const LONG_ERROR = [
  'Error: net::ERR_CONNECTION_RESET',
  '  at SimpleURLLoader.<anonymous> (node:internal/browser_init:2:114093)',
  '  while GET https://updates.example.test/orca/stable/latest-mac.yml?noCache=1jk2c9xq7 (attempt 3 of 3)',
  'Fallback feed https://mirror-2.example.test/orca/stable/latest-mac.yml returned 503 Service Unavailable'
].join('\n')

const nextFrame = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 120))

/** Opens a fold by its label; the button's text also holds its summary or narrow copy. */
function expand(frame: HTMLElement, label: string): void {
  if (label === 'Servers') {
    frame
      .querySelector<HTMLButtonElement>('[class*="about-servers"] button[aria-expanded]')
      ?.click()
    return
  }
  Array.from(frame.querySelectorAll<HTMLButtonElement>('button[aria-expanded]'))
    .find((button) => button.textContent?.trim().startsWith(label))
    ?.click()
}

export const upToDate = about({ state: 'not-available' })
export const upToDateNarrow = narrow(upToDate)
export const noServers = defineFixture({
  ...upToDate,
  store: {
    ...upToDate.store,
    runtimeEnvironments: [],
    remoteServerUpdates: new Map()
  }
})
export const checking = about({ state: 'checking', userInitiated: true })
export const available = about({
  state: 'available',
  version: NEXT,
  changelog: null
})
export const availableNarrow = narrow(available)
export const downloading = about({ state: 'downloading', version: NEXT, percent: 42 })
export const downloadingNarrow = narrow(downloading)
export const ready = about({ state: 'downloaded', version: NEXT })
export const readyNarrow = narrow(ready)
export const error = about({
  state: 'error',
  version: NEXT,
  message: LONG_ERROR,
  userInitiated: true
})
export const errorDetails = about(
  { state: 'error', version: NEXT, message: LONG_ERROR, userInitiated: true },
  { interact: (frame) => expand(frame, 'Show details') }
)
export const errorDetailsNarrow = narrow(
  about(
    { state: 'error', version: NEXT, message: LONG_ERROR, userInitiated: true },
    { interact: (frame) => expand(frame, 'Show details') }
  )
)
export const heldRelease = about({
  state: 'not-available',
  delayedUpdate: {
    version: NEXT,
    releasedAt: new Date(Date.now() - 2 * DAY_MS).toISOString(),
    availableAt: new Date(Date.now() + 5 * DAY_MS).toISOString(),
    delayDays: 7
  }
})

async function revealChannel(frame: HTMLElement): Promise<void> {
  frame
    .querySelector('[data-settings-group-heading]')
    ?.dispatchEvent(new MouseEvent('click', { bubbles: true, altKey: true }))
  await nextFrame()
}

export const channel = about(
  { state: 'not-available' },
  { width: CARD_520_FRAME, setup: () => stubApi(DEV_VERSION), interact: revealChannel }
)
export const channelNarrow = defineFixture({ ...channel, width: CARD_340_FRAME })

export const channelEmpty = about(
  { state: 'not-available' },
  {
    width: CARD_520_FRAME,
    setup: () => stubApi(DEV_VERSION, []),
    interact: revealChannel
  }
)
export const channelEmptyNarrow = defineFixture({ ...channelEmpty, width: CARD_340_FRAME })

export const channelOneBuild = about(
  { state: 'not-available' },
  {
    width: CARD_520_FRAME,
    setup: () => stubApi(DEV_VERSION, makeBuilds(1)),
    interact: revealChannel
  }
)

export const channelFortyBuilds = about(
  { state: 'not-available' },
  {
    width: CARD_520_FRAME,
    setup: () => stubApi(DEV_VERSION, makeBuilds(40)),
    interact: async (frame) => {
      await revealChannel(frame)
      frame.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="Build"]')?.click()
      await nextFrame()
    }
  }
)
export const channelFortyBuildsNarrow = defineFixture({
  ...channelFortyBuilds,
  width: CARD_340_FRAME
})

export const channelError = about(
  { state: 'not-available' },
  {
    width: CARD_520_FRAME,
    setup: () =>
      stubApi(DEV_VERSION, [], {
        listError: 'Could not reach the release feed.'
      }),
    interact: revealChannel
  }
)

export const serversOne = defineFixture({
  ...about({ state: 'not-available' }, { width: CARD_520_FRAME }),
  store: {
    ...upToDate.store,
    remoteServerUpdates: new Map([['env-1', server('env-1', 'studio-mac', 'available', '1.4.270')]])
  }
})

export const serversMany = defineFixture({
  ...about(
    { state: 'not-available' },
    { width: CARD_520_FRAME, interact: (frame) => expand(frame, 'Servers') }
  ),
  store: {
    ...upToDate.store,
    remoteServerUpdates: new Map(
      [
        server('env-1', 'studio-mac', 'failed', '1.4.270', {
          targetVersion: NEXT,
          error: 'Update failed'
        }),
        ...Array.from({ length: 20 }, (_, i) =>
          server(
            `env-r-${i + 1}`,
            `worker-${String(i + 1).padStart(2, '0')}`,
            'available',
            '1.4.270'
          )
        ),
        ...Array.from({ length: 4 }, (_, i) =>
          server(`env-m-${i + 1}`, `manual-box-${i + 1}`, 'manual', '1.4.260')
        ),
        ...Array.from({ length: 2 }, (_, i) =>
          server(`env-o-${i + 1}`, `offline-box-${i + 1}`, 'offline', '1.4.258')
        )
      ].map((entry) => [entry.environmentId, entry])
    )
  }
})
export const serversManyNarrow = defineFixture({ ...serversMany, width: CARD_340_FRAME })

export const servers = about(
  { state: 'not-available' },
  { interact: (frame) => expand(frame, 'Servers') }
)
export const serversNarrow = narrow(servers)

function clickButton(frame: HTMLElement, label: string, index = 0): HTMLButtonElement | undefined {
  const button = Array.from(frame.querySelectorAll<HTMLButtonElement>('button')).filter(
    (candidate) => candidate.textContent?.trim() === label
  )[index]
  button?.focus()
  button?.click()
  return button
}

/** B · Two-step: the first click arms the same button; nothing restarts until a second click. */
async function armUpdateAll(frame: HTMLElement): Promise<void> {
  clickButton(frame, 'Update 2')
  await nextFrame()
}

async function armOne(frame: HTMLElement): Promise<void> {
  expand(frame, 'Servers')
  await nextFrame()
  clickButton(frame, 'Update')
  await nextFrame()
}

export const serversArmed = about({ state: 'not-available' }, { interact: armUpdateAll })
export const serversArmedNarrow = narrow(serversArmed)
export const serversArmedOne = about({ state: 'not-available' }, { interact: armOne })
export const serversArmedOneNarrow = narrow(serversArmedOne)

const UPDATING_SERVERS = new Map(
  [
    server('env-1', 'build-box', 'downloading', '1.4.270', {
      targetVersion: NEXT,
      progress: 42
    }),
    server('env-2', 'gpu-west', 'restarting', '1.4.268', {
      targetVersion: NEXT
    }),
    server('env-3', 'edge-01', 'updated', NEXT, { targetVersion: NEXT }),
    server('env-4', 'lab-runner-with-a-very-long-host-name.internal', 'failed', '1.4.262', {
      targetVersion: NEXT,
      error: 'The replacement server did not reconnect within 2 minutes.'
    })
  ].map((entry) => [entry.environmentId, entry])
)

function serversIn(
  entries: Map<string, RemoteServerUpdateEntry>,
  runningNow: boolean
): ComponentFixture {
  const base = about({ state: 'not-available' }, { interact: (frame) => expand(frame, 'Servers') })
  return defineFixture({
    ...base,
    store: {
      ...base.store,
      remoteServerUpdates: entries,
      remoteServerUpdatesRunning: runningNow
    }
  })
}

export const serversUpdating = serversIn(UPDATING_SERVERS, true)
export const serversUpdatingNarrow = narrow(serversUpdating)
export const serversFailed = serversIn(
  new Map(
    [...UPDATING_SERVERS.values()].map((entry) => [
      entry.environmentId,
      entry.phase === 'failed'
        ? entry
        : {
            ...entry,
            phase: 'updated' as const,
            currentVersion: NEXT,
            progress: null
          }
    ])
  ),
  false
)
export const serversFailedNarrow = narrow(serversFailed)
function chatHold(legacy: boolean): ComponentFixture {
  const version = '1.4.270-reboot.abcdef123456'
  return serversIn(
    new Map([
      [
        'env-1',
        server('env-1', 'build-box', 'available', version, {
          managedOverSsh: true,
          targetVersion: NEXT,
          updateAnyway: legacy ? orcadUpdateConsent(version, 'legacy-chats') : undefined,
          error: managedServerOutcomeLabel({
            outcome: 'deferred',
            code: legacy ? ORCAD_UPDATE_LEGACY_CHATS_CODE : ORCAD_UPDATE_CHATS_RUNNING_CODE,
            firstBlockingChatTitle: legacy ? undefined : 'Review the release checklist'
          })
        })
      ]
    ]),
    false
  )
}
export const chatDeferred = chatHold(false)
export const chatDeferredNarrow = narrow(chatDeferred)
export const legacyChatHandoff = chatHold(true)
export const legacyChatHandoffNarrow = narrow(legacyChatHandoff)
export const serversDone = serversIn(
  new Map(
    [...UPDATING_SERVERS.values()].map((entry) => [
      entry.environmentId,
      {
        ...entry,
        phase: 'updated' as const,
        currentVersion: NEXT,
        progress: null,
        error: null
      }
    ])
  ),
  false
)
export const serversDoneNarrow = narrow(serversDone)

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

function patchServer(environmentId: string, patch: Partial<RemoteServerUpdateEntry>): void {
  useAppStore.setState((state) => {
    const current = state.remoteServerUpdates.get(environmentId)
    if (!current) {
      return {}
    }
    const next = new Map(state.remoteServerUpdates)
    next.set(environmentId, { ...current, ...patch })
    return { remoteServerUpdates: next }
  })
}

let flowRuns = 0

/** Fixture-only stand-in for the update run: download %, restart, then done (gpu-west fails once). */
async function simulateUpdates(environmentIds?: readonly string[]): Promise<void> {
  const ids = environmentIds ?? []
  const failOnce = flowRuns === 0
  flowRuns += 1
  useAppStore.setState({ remoteServerUpdatesRunning: true })
  for (const id of ids) {
    patchServer(id, { phase: 'queued', error: null })
  }
  for (const percent of [8, 42, 77, 100]) {
    for (const id of ids) {
      patchServer(id, { phase: 'downloading', progress: percent })
    }
    await wait(700)
  }
  for (const id of ids) {
    patchServer(id, { phase: 'restarting', progress: null })
  }
  await wait(1400)
  for (const id of ids) {
    patchServer(
      id,
      failOnce && id === 'env-2'
        ? { phase: 'failed', error: 'The replacement server did not reconnect within 2 minutes.' }
        : { phase: 'updated', currentVersion: NEXT, targetVersion: NEXT, liveTabCount: 0 }
    )
  }
  useAppStore.setState({ remoteServerUpdatesRunning: false })
}

/** Live flow for interaction checks: arm, confirm, watch rows update, then Retry the failure. */
export const serversFlow = defineFixture({
  ...servers,
  setup: () => {
    flowRuns = 0
    stubApi()
  },
  store: {
    ...servers.store,
    remoteServerUpdates: new Map(
      [
        server('env-1', 'build-box', 'available', '1.4.270', { liveTabCount: 2 }),
        server('env-2', 'gpu-west', 'available', '1.4.268')
      ].map((entry) => [entry.environmentId, entry])
    ),
    startRemoteServerUpdates: simulateUpdates
  }
})
export const serversFlowNarrow = narrow(serversFlow)

export const noServersNarrow = narrow(noServers)
export const checkingNarrow = narrow(checking)
export const errorNarrow = narrow(error)
export const heldReleaseNarrow = narrow(heldRelease)

/** Long hosts that share a prefix lose their middle, not their distinguishing end. */
export const serversSamePrefixNarrow = narrow(
  serversIn(
    new Map(
      [
        server('env-1', 'lab-runner-west-builder-01.internal', 'available', '1.4.270'),
        server('env-2', 'lab-runner-west-builder-02.internal', 'available', '1.4.268')
      ].map((entry) => [entry.environmentId, entry])
    ),
    false
  )
)

async function openManualHelp(frame: HTMLElement): Promise<void> {
  expand(frame, 'Servers')
  await nextFrame()
  frame.querySelector<HTMLButtonElement>('button[aria-label="About manual update"]')?.click()
  await nextFrame()
}

/** A manual server's install procedure opens from the (?) beside its status. */
export const serversManualHelp = about({ state: 'not-available' }, { interact: openManualHelp })
export const serversManualHelpNarrow = narrow(serversManualHelp)

/** A browser helper blocks the install; About names its process inline. */
export const browserInstallBlock = about(
  {
    state: 'error',
    version: NEXT,
    message: 'Install blocked',
    retryAction: 'install',
    installBlock: { reason: 'running-instances', instances: [{ pid: 48213, kind: 'browser' }] }
  },
  { interact: (frame) => expand(frame, 'Show details') }
)
export const browserInstallBlockNarrow = narrow(browserInstallBlock)

/** A coded updater error: translated prose, shown in the normal font. */
export const codedErrorDetails = about(
  // The payload main really sends: the message is the same English copy the code resolves to.
  {
    state: 'error',
    version: NEXT,
    ...updaterCodedMessage('macStagingTimeout'),
    userInitiated: true
  },
  { interact: (frame) => expand(frame, 'Show details') }
)
export const codedErrorDetailsNarrow = narrow(codedErrorDetails)
