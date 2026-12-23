import { afterEach, expect, it, vi } from 'vitest'
import type { PreparedCodexResumeHome } from '../host-env/codex-resume'
import type { RuntimePtyController } from '../../../runtime/terminal/lifecycle/runtime-pty-controller-contract'
import { installPtyRuntimeController } from './controller'

const { prepareWindowsCodexAccountRestart } = vi.hoisted(() => ({
  prepareWindowsCodexAccountRestart: vi.fn()
}))

vi.mock('./in-process-exit-observer', () => ({ observeInProcessWorkerExits: vi.fn() }))
vi.mock('../host-env/codex-restart-runtime', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  prepareWindowsCodexAccountRestart
}))

const TAB_ID = 'tab_codex_restart'
const LEAF_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const THREAD_ID = '00000000-0000-4000-8000-000000000786'

afterEach(() => {
  prepareWindowsCodexAccountRestart.mockReset()
})

it('releases the prepared Windows writer hold when a restart ends before spawn', async () => {
  const releaseWindowsWriterHold = vi.fn(async () => {})
  const prepared: PreparedCodexResumeHome = {
    providerSession: { key: 'session_id', id: THREAD_ID },
    preparation: Promise.resolve(null)
  }
  prepareWindowsCodexAccountRestart.mockResolvedValueOnce({
    prepared,
    releaseWindowsWriterHold
  })
  let installed: RuntimePtyController | undefined
  installPtyRuntimeController({
    runtime: {
      setPtyController: (next: RuntimePtyController) => {
        installed = next
      }
    },
    adoptStablePane: async () => null,
    requestSerializedBuffer: async () => null
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the test invokes only prepareCodexAccountRestart.
  } as unknown as Parameters<typeof installPtyRuntimeController>[0])
  const prepare = installed?.prepareCodexAccountRestart
  expect(prepare).toBeDefined()
  const restart = await prepare!({
    paneKey: `${TAB_ID}:${LEAF_ID}`,
    replacesPtyId: 'pty-old',
    resumeProviderSession: undefined,
    command: undefined,
    stop: async () => {},
    hasStopResult: () => false
  })

  restart.release()

  expect(releaseWindowsWriterHold).toHaveBeenCalledTimes(1)
})
