import type { ProfileStateDomainPatch } from '../../profile-state/documents/profile-state-domain-patches'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, vi } from 'vitest'
import type { AutomationRun } from '../../../../shared/automations/history/automation-run'
import type {
  AutomationRunsPatchInput,
  ProfileStateAutomationRunsPatch
} from '../../profile-state/automation-runs/profile-state-automation-runs-model'
import { serializeAutomationRunsPatch } from '../../profile-state/automation-runs/profile-state-automation-runs-patch-codec'
import { buildProfileStateCutoverFixture } from '../../profile-state-cutover-fixture'
import { ProfileStateSqliteAuthority } from '../../profile-state/profile-state-sqlite-authority'
import { writeVersionedProfileStateExport } from '../../profile-state/legacy-json/profile-state-versioned-export'
import type {
  AsyncProfileStateAuthority,
  ProfileStateDomainReplacement
} from './profile-state-authority'
import { Store } from '../store'
import { toSshExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { profileStateWriterPatching } from '../../profile-state/documents/profile-state-patched-domains'
import type { ProfileSlackMirrorWrite } from '../../profile-state/documents/profile-state-slack-mirror'
import { writeProfileSlackMirror } from '../../profile-state/writer/profile-state-slack-mirror-writer'

export function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((accept, refuse) => {
    resolve = accept
    reject = refuse
  })
  return { promise, resolve, reject }
}

export class DelayedAuthority implements AsyncProfileStateAuthority {
  readonly asynchronous = true
  private next:
    | { started: ReturnType<typeof deferred<void>>; finish: ReturnType<typeof deferred<void>> }
    | undefined
  readonly captures: ProfileStateDomainReplacement[][] = []
  readonly patchCaptures: ProfileStateDomainPatch[][] = []
  readonly slackCaptures: ProfileSlackMirrorWrite[] = []
  readonly automationRunPatchCaptures: ProfileStateAutomationRunsPatch[] = []
  private failNext = false
  readonly close = vi.fn(async () => {
    this.inner.close()
  })

  constructor(readonly inner: ProfileStateSqliteAuthority) {}

  failNextWrite() {
    this.failNext = true
  }

  pause() {
    const gate = { started: deferred<void>(), finish: deferred<void>() }
    this.next = gate
    return gate
  }

  assertWritable() {}
  async abort() {}
  readSerializedState() {
    return this.inner.readSerializedState()
  }
  async assertCurrentRevision() {
    await this.dispatch(() => this.inner.assertCurrentRevision())
  }
  async writeSlackMirror(write: ProfileSlackMirrorWrite) {
    this.slackCaptures.push(write)
    await this.dispatch(
      () => writeProfileSlackMirror(this.inner.openDatabase, this.inner.revision, write),
      true
    )
  }
  async writeSerializedState(payload: Buffer) {
    const captured = Buffer.from(payload)
    await this.dispatch(() => this.inner.writeSerializedState(captured), true)
  }
  async writeSerializedDomains(
    replacements: readonly ProfileStateDomainReplacement[],
    patches?: readonly ProfileStateDomainPatch[]
  ) {
    const captured = structuredClone(replacements)
    const capturedPatches = patches && structuredClone(patches)
    this.captures.push([...captured])
    this.patchCaptures.push([...(capturedPatches ?? [])])
    await this.dispatch(
      () =>
        this.inner.writeSerializedDomains(captured, {
          patches: capturedPatches,
          patching: profileStateWriterPatching
        }),
      true
    )
  }
  async writeCompleteSerializedDomains(
    replacements: readonly ProfileStateDomainReplacement[],
    patches?: readonly ProfileStateDomainPatch[],
    automationRunsPatch?: AutomationRunsPatchInput
  ) {
    const captured = structuredClone(replacements)
    const capturedPatches = patches && structuredClone(patches)
    const capturedRunPatch = automationRunsPatch
      ? serializeAutomationRunsPatch(automationRunsPatch)
      : undefined
    this.captures.push([...captured])
    this.patchCaptures.push([...(capturedPatches ?? [])])
    if (capturedRunPatch) {
      this.automationRunPatchCaptures.push(capturedRunPatch)
    }
    await this.dispatch(
      () =>
        this.inner.writeCompleteSerializedDomains(captured, {
          patches: capturedPatches,
          patching: profileStateWriterPatching,
          ...(capturedRunPatch ? { automationRunsPatch: capturedRunPatch } : {})
        }),
      true
    )
  }
  async writeSerializedAutomationRuns(
    replacements: readonly ProfileStateDomainReplacement[],
    runs: readonly AutomationRun[],
    patches?: readonly ProfileStateDomainPatch[]
  ) {
    const captured = structuredClone(replacements)
    const capturedRuns = structuredClone(runs)
    const capturedPatches = patches && structuredClone(patches)
    this.captures.push([...captured])
    this.patchCaptures.push([...(capturedPatches ?? [])])
    // As the writer worker runs `write-automation`, committing run deltas and patches atomically.
    await this.dispatch(
      () =>
        this.inner.writeSerializedDomains(captured, {
          automationRunsAfter: capturedRuns,
          patches: capturedPatches,
          patching: profileStateWriterPatching
        }),
      true
    )
  }
  async writeAutomationRunsPatch(
    replacements: readonly ProfileStateDomainReplacement[],
    patch: AutomationRunsPatchInput,
    patches?: readonly ProfileStateDomainPatch[]
  ) {
    const captured = structuredClone(replacements)
    const capturedRunPatch = serializeAutomationRunsPatch(patch)
    const capturedPatches = patches && structuredClone(patches)
    this.captures.push([...captured])
    this.patchCaptures.push([...(capturedPatches ?? [])])
    this.automationRunPatchCaptures.push(capturedRunPatch)
    await this.dispatch(
      () =>
        this.inner.writeSerializedDomains(captured, {
          automationRunsPatch: capturedRunPatch,
          patches: capturedPatches,
          patching: profileStateWriterPatching
        }),
      true
    )
  }
  async writeJsonExport(path: string) {
    return this.inner.writeJsonExport(path)
  }
  async writeLatestJsonExport(path: string) {
    return writeVersionedProfileStateExport(path, this.inner.writeJsonExport.bind(this.inner))
  }
  async quarantineDatabase(root?: string, reason?: string) {
    return this.inner.quarantineDatabase(root, reason)
  }
  private async dispatch(operation: () => void, write = false) {
    const gate = this.next
    this.next = undefined
    gate?.started.resolve()
    await gate?.finish.promise
    if (write && this.failNext) {
      this.failNext = false
      throw new Error('profile_state_write_failed')
    }
    operation()
  }
}

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup()
  }
  vi.restoreAllMocks()
})

export async function fixture(
  legacyOpenCodeGoApiKey?: string,
  retainedChatSetting: Record<string, unknown> = {}
) {
  const directory = mkdtempSync(join(tmpdir(), 'orca-worker-coordination-'))
  const path = join(directory, 'profile-state.db')
  const inner = new ProfileStateSqliteAuthority(path, 'coordination-test')
  const initial = buildProfileStateCutoverFixture(directory)
  inner.writeSerializedState(
    Buffer.from(
      JSON.stringify({
        ...initial,
        settings: {
          ...initial.settings,
          ...retainedChatSetting,
          ...(legacyOpenCodeGoApiKey ? { opencodeGoApiKey: legacyOpenCodeGoApiKey } : {})
        }
      })
    )
  )
  const authority = new DelayedAuthority(inner)
  const store = new Store({
    dataFile: join(directory, 'orca-data.json'),
    profileStateAuthority: authority
  })
  cleanups.push(async () => {
    await store.freezeWritesAsync()
    rmSync(directory, { recursive: true, force: true })
  })
  await store.flushPendingOrThrowAsync()
  authority.captures.length = 0
  const readState = () => {
    const reader = new ProfileStateSqliteAuthority(path, 'coordination-test')
    try {
      return JSON.parse(reader.readSerializedState() ?? '{}')
    } finally {
      reader.close()
    }
  }
  return { store, authority, readState, path, dataFile: join(directory, 'orca-data.json') }
}

export async function withReopenedProfileStore(
  saved: { settings: { workspaceDir: string } },
  filename: string,
  inspect: (store: Store) => void | Promise<void>
) {
  const store = new Store({
    serializedState: JSON.stringify(saved),
    dataFile: join(saved.settings.workspaceDir, filename)
  })
  try {
    await inspect(store)
  } finally {
    await store.freezeWritesAsync()
  }
}

// Runtime spawns bind only a pane admitted before the process starts.
export async function admitRuntimeSpawnPane(
  store: Store,
  pane: { worktreeId: string; tabId: string; leafId: string },
  connectionId?: string | null
): Promise<void> {
  await store.admitTerminalPane(
    {
      type: 'createTerminalTab',
      workspace: pane.worktreeId,
      tabId: pane.tabId,
      leafId: pane.leafId
    },
    connectionId ? toSshExecutionHostId(connectionId) : undefined
  )
}
