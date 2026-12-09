import { setRendererUiLanguage } from '@/i18n/i18n'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { setLocalRuntimeCapabilitiesForTests } from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import {
  WORKSPACE_CLEANUP_PROFILE_STORAGE_RECLAIM_CAPABILITY,
  WORKSPACE_CLEANUP_PROFILE_STORAGE_EXTENDED_RECLAIM_CAPABILITY,
  type WorkspaceCleanupProfileStorageStatus,
  type WorkspaceCleanupTemporaryPreview
} from '../../../../../shared/workspace-cleanup/workspace-cleanup-profile-storage'
import { WorkspaceCleanupStorageSection } from './workspace-cleanup-storage-section'

const sampledAt = Date.now()
const initialStatus: WorkspaceCleanupProfileStorageStatus = {
  stateDirectory: '/sample/orca-profile',
  running: false,
  scanId: null,
  startedAt: null,
  finishedAt: null,
  result: null,
  error: null,
  volume: {
    totalBytes: 995_000_000_000,
    freeBytes: 32_000_000_000,
    availableBytes: 43_000_000_000,
    sampledAt
  },
  temporaryCleanup: null
}

const blocked = { activeSessions: 1, unverifiedSessions: 1, retainedParks: 1 }

function setup(completed = false, retained = false): void {
  let status: WorkspaceCleanupProfileStorageStatus = completed
    ? {
        ...initialStatus,
        temporaryCleanup: {
          id: 'sample-complete',
          running: false,
          startedAt: sampledAt - 10_000,
          finishedAt: sampledAt,
          result: { removed: 2, failed: 0, incomplete: true, blocked },
          error: null
        }
      }
    : initialStatus
  setLocalRuntimeCapabilitiesForTests([
    WORKSPACE_CLEANUP_PROFILE_STORAGE_RECLAIM_CAPABILITY,
    WORKSPACE_CLEANUP_PROFILE_STORAGE_EXTENDED_RECLAIM_CAPABILITY
  ])
  document.documentElement.dataset.temporaryCleanupStarts = '0'
  Object.assign(window.api, {
    runtime: {
      ...window.api.runtime,
      call: async ({ method, params }: { method: string; params?: unknown }) => {
        const discardGeneratedOutputs =
          typeof params === 'object' &&
          params !== null &&
          'discardGeneratedOutputs' in params &&
          params.discardGeneratedOutputs === true
        const includeLegacyScratch =
          typeof params === 'object' &&
          params !== null &&
          'includeLegacyScratch' in params &&
          params.includeLegacyScratch === true
        const expireGitSandboxes =
          typeof params === 'object' &&
          params !== null &&
          'expireGitSandboxes' in params &&
          params.expireGitSandboxes === true
        const preview: WorkspaceCleanupTemporaryPreview = {
          evaluatedAt: Date.now(),
          kept: 7,
          incomplete: false,
          blocked,
          ...(retained
            ? {
                recoveryArchive: {
                  sampledAt: Date.now(),
                  bytes: 1.4 * 1024 ** 3,
                  budgetBytes: 10 * 1024 ** 3,
                  retentionDays: 30,
                  pending: false
                },
                retainedCheckouts: [
                  {
                    path: '/sample/orca-profile/chat-temporary/old-copy/source',
                    reason: 'Checkout is active or its activity cannot be verified'
                  },
                  {
                    path: '/sample/orca-profile/chat-temporary/earlier-copy/source',
                    reason: 'Retained checkout depends on these Git objects'
                  }
                ]
              }
            : {}),
          retainedParks: [
            {
              path: '/sample/orca-profile/chat-temporary/recovery/.orca-removing-example',
              originalPath: '/sample/orca-profile/chat-temporary/recovery/source/out',
              reason: 'The original location is occupied; temporary data was retained for recovery.'
            }
          ],
          candidates: includeLegacyScratch
            ? [
                {
                  path: '/sample/orca-profile/chat-scratch/old-report/copy/node_modules',
                  reason: 'generated-output'
                }
              ]
            : expireGitSandboxes
              ? [
                  {
                    path: '/sample/orca-profile/chat-temporary/old-copy/source',
                    reason: 'idle'
                  }
                ]
              : discardGeneratedOutputs
                ? [
                    {
                      path: '/sample/orca-profile/chat-temporary/old-copy/source/node_modules',
                      reason: 'generated-output'
                    },
                    {
                      path: '/sample/orca-profile/chat-temporary/old-copy/source/out',
                      reason: 'generated-output'
                    }
                  ]
                : []
        }
        if (method === 'workspaceCleanup.profileStorage.temporaryCleanup') {
          const calls = Number(document.documentElement.dataset.temporaryCleanupStarts ?? 0) + 1
          document.documentElement.dataset.temporaryCleanupStarts = String(calls)
          status = {
            ...initialStatus,
            temporaryCleanup: {
              id: 'sample-cleanup',
              running: true,
              startedAt: Date.now(),
              finishedAt: null,
              result: null,
              error: null
            }
          }
        }
        return {
          id: 'fixture',
          ok: true,
          result: method === 'workspaceCleanup.profileStorage.temporaryPreview' ? preview : status
        }
      }
    }
  })
}

async function settle(): Promise<void> {
  await new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
  )
}

async function openReview(frame: HTMLElement, includeGenerated: boolean): Promise<void> {
  await setRendererUiLanguage('en')
  await settle()
  const document = frame.ownerDocument
  Array.from(document.querySelectorAll('button'))
    .find((button) => button.textContent?.trim() === 'Review cleanup')
    ?.click()
  await settle()
  if (includeGenerated) {
    document.querySelector<HTMLButtonElement>('[role="checkbox"]')?.click()
    await settle()
  }
}

export const defaultOptOut = defineFixture({
  width: 980,
  store: { settings: { ...getDefaultSettings('/sample'), uiLanguage: 'en' } },
  setup,
  render: () => <WorkspaceCleanupStorageSection owner={{ kind: 'local' }} />,
  interact: (frame) => openReview(frame, false)
})

export const reviewGeneratedOutputs = defineFixture({
  width: 980,
  store: { settings: { ...getDefaultSettings('/sample'), uiLanguage: 'en' } },
  setup,
  render: () => <WorkspaceCleanupStorageSection owner={{ kind: 'local' }} />,
  interact: (frame) => openReview(frame, true)
})

export const backgroundCleanup = defineFixture({
  width: 980,
  store: { settings: { ...getDefaultSettings('/sample'), uiLanguage: 'en' } },
  setup,
  render: () => <WorkspaceCleanupStorageSection owner={{ kind: 'local' }} />,
  interact: async (frame) => {
    await openReview(frame, true)
    Array.from(frame.ownerDocument.querySelectorAll('button'))
      .find((button) => button.textContent?.trim() === 'Clean eligible temporary files')
      ?.click()
    await settle()
    await new Promise((resolve) => setTimeout(resolve, 350))
  }
})

export const heldCleanupResult = defineFixture({
  width: 980,
  store: { settings: { ...getDefaultSettings('/sample'), uiLanguage: 'en' } },
  setup: () => setup(true),
  render: () => <WorkspaceCleanupStorageSection owner={{ kind: 'local' }} />,
  interact: async () => {
    await setRendererUiLanguage('en')
    await settle()
  }
})

export const reviewLegacyScratch = defineFixture({
  width: 980,
  store: { settings: { ...getDefaultSettings('/sample'), uiLanguage: 'en' } },
  setup,
  render: () => <WorkspaceCleanupStorageSection owner={{ kind: 'local' }} />,
  interact: async (frame) => {
    await openReview(frame, false)
    frame.ownerDocument.querySelectorAll<HTMLButtonElement>('[role="checkbox"]')[2]?.click()
    await settle()
  }
})

export const reviewExpiredGitCopies = defineFixture({
  width: 980,
  store: { settings: { ...getDefaultSettings('/sample'), uiLanguage: 'en' } },
  setup,
  render: () => <WorkspaceCleanupStorageSection owner={{ kind: 'local' }} />,
  interact: async (frame) => {
    await openReview(frame, false)
    frame.ownerDocument.querySelectorAll<HTMLButtonElement>('[role="checkbox"]')[1]?.click()
    await settle()
  }
})

export const retainedCheckouts = defineFixture({
  width: 980,
  store: { settings: { ...getDefaultSettings('/sample'), uiLanguage: 'en' } },
  setup: () => setup(false, true),
  render: () => <WorkspaceCleanupStorageSection owner={{ kind: 'local' }} />,
  interact: (frame) => openReview(frame, false)
})
