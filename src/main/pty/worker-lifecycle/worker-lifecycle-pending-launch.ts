import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { access, mkdir, realpath } from 'node:fs/promises'
import { constants } from 'node:fs'
import { dirname, join } from 'node:path'
import { getAppEnvironment, hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { WorkerLifecycleHostBinding } from '../../runtime/rpc/worker-lifecycle/worker-lifecycle-grant'
import {
  prepareWorkerLifecycleCodexLaunch,
  type WorkerLifecycleCodexLaunchInput
} from './worker-lifecycle-codex-launch'
import { createWorkerLifecycleRuntimeSession } from './worker-lifecycle-runtime-session'
import { assertWorkerLifecycleCodexPolicy } from './worker-lifecycle-codex-policy'

type PendingLaunch = {
  captureOpen: boolean
  claimed: boolean
  session?: ReturnType<typeof createWorkerLifecycleRuntimeSession>
}
const pending = new AsyncLocalStorage<PendingLaunch>()

/** The orchestration start owns this scope; ordinary terminal/renderer requests cannot create it. */
export function createWorkerLifecyclePendingLaunch() {
  const state: PendingLaunch = { captureOpen: true, claimed: false }
  return {
    run: async <T>(operation: () => Promise<T>): Promise<T> =>
      pending.run(state, async () => {
        try {
          return await operation()
        } finally {
          state.captureOpen = false
        }
      }),
    close() {
      state.captureOpen = false
      state.session?.close()
    },
    async activate(runtime: OrcaRuntimeService, binding: () => WorkerLifecycleHostBinding) {
      if (!state.session) {
        return false
      }
      await state.session.activate(runtime, binding())
      return true
    }
  }
}

export async function captureWorkerLifecycleLaunch(
  input: Omit<WorkerLifecycleCodexLaunchInput, 'assertPolicySupported' | 'custodyPaths'> & {
    supportedOwner: boolean
    sessionId: string | undefined
    paneKey: string | null | undefined
    decorateCommand(command: string): string
  }
) {
  const state = pending.getStore()
  if (
    !state?.captureOpen ||
    state.claimed ||
    process.platform !== 'darwin' ||
    !input.supportedOwner ||
    !input.executesOnThisHost ||
    !input.freshTerminal ||
    input.customWrapper ||
    !input.sessionId ||
    !input.paneKey ||
    !hasAppEnvironment()
  ) {
    return undefined
  }
  const environment = getAppEnvironment()
  const helperPath = join(dirname(environment.getPath('exe')), 'orca-worker-lifecycle')
  // Old/headless bundles keep their existing transport; never copy an unsigned helper into place.
  if (
    !(await access(helperPath, constants.X_OK).then(
      () => true,
      () => false
    ))
  ) {
    return undefined
  }
  const profile = await realpath(environment.getPath('userData'))
  const socketRoot = join(profile, 'wl')
  await mkdir(socketRoot, { mode: 0o700, recursive: true })
  if ((await realpath(socketRoot)) !== socketRoot) {
    throw new Error('Worker lifecycle socket directory changed identity.')
  }
  const prepared = await prepareWorkerLifecycleCodexLaunch({
    ...input,
    custodyPaths: [helperPath, profile, socketRoot],
    assertPolicySupported: assertWorkerLifecycleCodexPolicy
  }).catch(() => undefined)
  if (!state.captureOpen || state.claimed) {
    throw new Error('Worker lifecycle launch was replaced.')
  }
  // Selection grants nothing; unsupported policy keeps the existing terminal transport.
  if (!prepared) {
    return undefined
  }
  state.claimed = true
  const session = createWorkerLifecycleRuntimeSession({
    plan: {
      launchId: randomUUID(),
      helperPath,
      socketRoot,
      codexNativePath: prepared.codexNativePath,
      launcherPaths: prepared.launcherPaths
    },
    sessionId: input.sessionId,
    paneKey: input.paneKey,
    async commandForPin(event) {
      return input.decorateCommand(
        await prepared.apply({
          signedHelperPath: helperPath,
          socketPath: event.socketPath,
          pid: event.broker.pid,
          version: event.broker.version
        })
      )
    }
  })
  state.session = session
  return session.launch
}
