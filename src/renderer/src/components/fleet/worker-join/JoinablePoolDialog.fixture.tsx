import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { JoinablePool } from '../../../../../shared/orchestration/worker-join/worker-join-contract'
import { JoinablePoolDialog } from './JoinablePoolDialog'
import type { WorkerJoin } from './use-worker-join'

const IMAGE = `registry.example.com/orca/worker@sha256:${'a'.repeat(64)}`
const list = { items: [], error: null }
const join: WorkerJoin = {
  links: list,
  workers: list,
  pools: list,
  image: {
    workerImage: { image: IMAGE, version: '1.4.0', source: 'setting' },
    workerChart: null,
    coordinatorVersion: '1.4.0'
  },
  reload: () => {},
  createLink: async () => null,
  revokeLink: async () => false,
  removeWorker: async () => false,
  createPool: async () => null,
  updatePool: async () => null,
  readUpgradeCommand: async () => null,
  deletePool: async () => false,
  readInstallCommand: async () => null,
  readInstallCommandPreview: async () => null,
  readValues: async () => null,
  readBundle: async () => null
}

const pool: JoinablePool = {
  name: 'build-pool',
  maxMembers: 6,
  memberMaxWorkers: null,
  accepts: ['light', 'heavy'],
  labels: {},
  trust: 'restricted',
  size: { cpu: 2, memoryMib: 4096, ephemeralMib: 10240 },
  image: IMAGE,
  namespace: 'build-pool',
  persistentStorage: true,
  storageClass: null,
  storageGib: 40,
  volumeOnRetire: 'delete',
  mode: 'on-demand',
  onDemand: {
    minIdle: 1,
    maxPods: 6,
    maxSize: null,
    heavySize: { cpu: 8, memoryMib: 16384, ephemeralMib: 51200 },
    totalCpu: 32,
    totalMemoryMib: 65536,
    idleTimeoutMinutes: 30
  },
  createdAt: '2026-12-01T00:00:00.000Z'
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 250))

function clickButton(text: string): void {
  ;[...document.querySelectorAll<HTMLButtonElement>('button')]
    .find((button) => button.textContent?.trim().startsWith(text))
    ?.click()
}

function checkboxBeside(text: string): HTMLButtonElement | null | undefined {
  return [...document.querySelectorAll('label')]
    .find((label) => label.textContent?.includes(text))
    ?.querySelector<HTMLButtonElement>('button[role="checkbox"]')
}

/** Scrolls the form to its "Limit workers" checkbox. */
async function showLimit(): Promise<void> {
  checkboxBeside('Limit workers')?.scrollIntoView({ block: 'center' })
  await settle()
}

/** Opens Advanced, turns persistent storage on and scrolls the form to it. */
async function showStorage(turnOn: boolean): Promise<void> {
  clickButton('Advanced')
  await settle()
  if (turnOn) {
    checkboxBeside('Persistent storage per pod')?.click()
    await settle()
  }
  for (const scroller of document.querySelectorAll<HTMLElement>('.scrollbar-sleek')) {
    scroller.scrollTop = scroller.scrollHeight
  }
  await settle()
}

const render = (edit?: JoinablePool) => () => (
  <JoinablePoolDialog join={join} pool={edit} onClose={() => {}} />
)

export const createOnDemand = defineFixture({ width: 640, render: render() })

export const createOnDemandStorage = defineFixture({
  width: 640,
  render: render(),
  interact: () => showStorage(true)
})

export const createFixedStorage = defineFixture({
  width: 640,
  render: render(),
  interact: async () => {
    clickButton('Fixed pods')
    await settle()
    await showStorage(true)
  }
})

export const editOnDemand = defineFixture({
  width: 640,
  render: render(pool),
  interact: async () => {
    ;[...document.querySelectorAll('span')]
      .find((span) => span.textContent === 'Heavy pod size (optional)')
      ?.scrollIntoView({ block: 'start' })
    await settle()
  }
})

export const editOnDemandStorage = defineFixture({
  width: 640,
  render: render(pool),
  interact: () => showStorage(false)
})

// ci-pool with its opt-in limit of 2 agents per pod ticked.
export const editLimited = defineFixture({
  width: 640,
  render: render({ ...pool, name: 'ci-pool', namespace: 'ci-pool', memberMaxWorkers: 2 }),
  interact: showLimit
})

// ci-pool with no limit: pods take agents while their own requests have room.
export const editUnlimited = defineFixture({
  width: 640,
  render: render({ ...pool, name: 'ci-pool', namespace: 'ci-pool' }),
  interact: showLimit
})
