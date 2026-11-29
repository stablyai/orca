// Child process for the batch crash test: opens a real Store on a seeded database, fires layout commands, reports acks.
import { join } from 'node:path'
import { setAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { setSecretStore } from '../../../../shared/secure-storage/secret-store'
import type { AutomationRun } from '../../../../shared/automations/history/automation-run'
import type { ProfileStateDomainPatch } from '../../profile-state/documents/profile-state-domain-patches'
import { profileStateWriterPatching } from '../../profile-state/documents/profile-state-patched-domains'
import { ProfileStateSqliteAuthority } from '../../profile-state/profile-state-sqlite-authority'
import { writeVersionedProfileStateExport } from '../../profile-state/legacy-json/profile-state-versioned-export'
import { Store } from '../store'
import type {
  AsyncProfileStateAuthority,
  ProfileStateDomainReplacement
} from './profile-state-authority'

const [directory, countArgument, writeDelayArgument] = process.argv.slice(2)
const count = Number(countArgument)
const writeDelayMs = Number(writeDelayArgument)
const workspace = 'repo-local::/fixture/local'

/** Real SQLite writes off the caller's turn, each taking a little while, like the writer thread. */
class SlowAuthority implements AsyncProfileStateAuthority {
  readonly asynchronous = true
  constructor(private readonly inner: ProfileStateSqliteAuthority) {}
  assertWritable() {}
  async abort() {}
  async close() {
    this.inner.close()
  }
  readSerializedState() {
    return this.inner.readSerializedState()
  }
  async assertCurrentRevision() {
    this.inner.assertCurrentRevision()
  }
  async writeSerializedState(payload: Buffer) {
    const captured = Buffer.from(payload)
    await this.slow(() => this.inner.writeSerializedState(captured))
  }
  async writeSerializedDomains(
    replacements: readonly ProfileStateDomainReplacement[],
    patches?: readonly ProfileStateDomainPatch[]
  ) {
    const captured = structuredClone(replacements)
    const capturedPatches = patches && structuredClone(patches)
    await this.slow(() =>
      this.inner.writeSerializedDomains(captured, {
        patches: capturedPatches,
        patching: profileStateWriterPatching
      })
    )
  }
  async writeCompleteSerializedDomains(
    replacements: readonly ProfileStateDomainReplacement[],
    patches?: readonly ProfileStateDomainPatch[]
  ) {
    const captured = structuredClone(replacements)
    const capturedPatches = patches && structuredClone(patches)
    await this.slow(() =>
      this.inner.writeCompleteSerializedDomains(captured, {
        patches: capturedPatches,
        patching: profileStateWriterPatching
      })
    )
  }
  async writeSerializedAutomationRuns(
    replacements: readonly ProfileStateDomainReplacement[],
    runs: readonly AutomationRun[]
  ) {
    const captured = structuredClone(replacements)
    const capturedRuns = structuredClone(runs)
    await this.slow(() => this.inner.writeSerializedAutomationRuns(captured, capturedRuns))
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
  private async slow(operation: () => void) {
    await new Promise((resolve) => setTimeout(resolve, writeDelayMs))
    operation()
  }
}

async function main(): Promise<void> {
  setAppEnvironment({
    getPath: () => directory,
    getAppPath: () => directory,
    getVersion: () => '0.0.0',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: (code) => process.exit(code),
    getAppMetrics: () => []
  })
  setSecretStore({
    isEncryptionAvailable: () => true,
    encryptString: (plainText) => Buffer.from(`sealed:${plainText}`),
    decryptString: (cipher) => cipher.toString().replace(/^sealed:/, ''),
    describeProtectionGap: () => null
  })
  const inner = new ProfileStateSqliteAuthority(join(directory, 'profile-state.db'), 'topology')
  const store = new Store({
    dataFile: join(directory, 'orca-data.json'),
    profileStateAuthority: new SlowAuthority(inner)
  })
  await store.flushPendingOrThrowAsync()
  process.stdout.write('ready\n')
  const open = (index: number) =>
    store.applyLayoutCommand!({
      type: 'openBrowserTab',
      workspace,
      tabId: `tab-${index}`,
      browserTabId: `tab-${index}`,
      pageId: `tab-${index}-page`
    }).then((outcome) => {
      process.stdout.write(`${outcome.ok ? 'ack' : 'refused'} ${index}\n`)
    })
  // The rest arrive while command 0's write is in flight, so they queue behind it as one batch.
  const first = open(0)
  await new Promise((resolve) => setTimeout(resolve, writeDelayMs / 2))
  await Promise.all([first, ...Array.from({ length: count - 1 }, (_, index) => open(index + 1))])
  process.stdout.write('done\n')
  // Only the parent's kill ends this process, so every run models a crash.
  setInterval(() => {}, 1_000)
}

void main().catch((error) => {
  process.stderr.write(`${String(error?.stack ?? error)}\n`)
  process.exit(1)
})
