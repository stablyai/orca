import { randomUUID } from 'node:crypto'
import { realpath, statfs } from 'node:fs/promises'
import { errorMessage } from '../../../shared/errors/error-message'
import type {
  WorkspaceCleanupProfileStorageStatus,
  ProfileStorageVolume
} from '../../../shared/workspace-cleanup/workspace-cleanup-profile-storage'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { reclaimWorkspaceCleanupTemporaryStorage } from './workspace-cleanup-temporary-storage'
import { inspectAgentStorage } from '../../native-chat/conversation-files/agent-storage-overview'

type ProfileStorageState = WorkspaceCleanupProfileStorageStatus & {
  job: Promise<void> | null
  volumeRead: Promise<void> | null
  volumeReadAt: number
}

// Host-owned work survives panel closures and is shared by windows and remote clients.
const profiles = new Map<string, ProfileStorageState>()

async function profileState(directory: string): Promise<ProfileStorageState> {
  const canonical = await realpath(directory)
  let state = profiles.get(canonical)
  if (!state) {
    state = {
      stateDirectory: canonical,
      running: false,
      scanId: null,
      startedAt: null,
      finishedAt: null,
      result: null,
      error: null,
      volume: null,
      temporaryCleanup: null,
      job: null,
      volumeRead: null,
      volumeReadAt: 0
    }
    profiles.set(canonical, state)
  }
  return state
}

async function readVolume(directory: string): Promise<ProfileStorageVolume | null> {
  try {
    const volume = await statfs(directory)
    return {
      totalBytes: volume.blocks * volume.bsize,
      freeBytes: volume.bfree * volume.bsize,
      availableBytes: volume.bavail * volume.bsize,
      sampledAt: Date.now()
    }
  } catch {
    return null
  }
}

async function refreshVolume(state: ProfileStorageState, force = false): Promise<void> {
  if (!state.volumeRead && (force || Date.now() - state.volumeReadAt >= 60_000)) {
    state.volumeReadAt = Date.now()
    state.volumeRead = readVolume(state.stateDirectory).then((volume) => {
      state.volume = volume
      state.volumeRead = null
    })
  }
  await state.volumeRead
}

function snapshot(state: ProfileStorageState): WorkspaceCleanupProfileStorageStatus {
  const { job: _job, volumeRead: _volumeRead, volumeReadAt: _volumeReadAt, ...report } = state
  return { ...report }
}

export async function workspaceCleanupProfileStorageStatus(
  directory: string
): Promise<WorkspaceCleanupProfileStorageStatus> {
  const state = await profileState(directory)
  await refreshVolume(state)
  return snapshot(state)
}

export async function startWorkspaceCleanupProfileStorage(
  directory: string,
  refresh = false
): Promise<WorkspaceCleanupProfileStorageStatus> {
  const state = await profileState(directory)
  if (state.job || (!refresh && state.result)) {
    return snapshot(state)
  }
  state.running = true
  state.scanId = randomUUID()
  state.startedAt = Date.now()
  state.error = null
  state.job = inspectAgentStorage(state.stateDirectory)
    .then(
      (result) => {
        state.result = { ...result, measuredAt: Date.now() }
      },
      (error: unknown) => {
        state.error = errorMessage(error)
      }
    )
    .then(async () => {
      await refreshVolume(state, true)
      state.finishedAt = Date.now()
      state.running = false
      state.job = null
    })
  return snapshot(state)
}

export async function startWorkspaceCleanupTemporaryStorage(
  runtime: OrcaRuntimeService,
  directory: string,
  generated = false,
  includeLegacyScratch = false,
  expireGitSandboxes = false
): Promise<WorkspaceCleanupProfileStorageStatus> {
  const state = await profileState(directory)
  if (state.job) {
    if (state.temporaryCleanup?.running) {
      return snapshot(state)
    }
    throw new Error('A storage measurement is running; try cleanup after it finishes.')
  }
  const job = {
    id: randomUUID(),
    running: true,
    startedAt: Date.now(),
    finishedAt: null,
    result: null,
    error: null
  }
  state.temporaryCleanup = job
  state.job = reclaimWorkspaceCleanupTemporaryStorage(
    runtime,
    state.stateDirectory,
    generated,
    includeLegacyScratch,
    expireGitSandboxes
  )
    .then(
      (result) => {
        state.temporaryCleanup = { ...job, result }
      },
      (error: unknown) => {
        state.temporaryCleanup = { ...job, error: errorMessage(error) }
      }
    )
    .then(async () => {
      await refreshVolume(state, true)
      if (state.temporaryCleanup) {
        state.temporaryCleanup = {
          ...state.temporaryCleanup,
          running: false,
          finishedAt: Date.now()
        }
      }
      state.job = null
    })
  return snapshot(state)
}
