import { expect, it, vi } from 'vitest'
import { runWslProcess } from '../../../../wsl/execution/wsl-runner'
import {
  prepareOpenCodeWslReaders,
  waitForOpenCodeWslReader
} from './opencode-wsl-runtime-preparation'

vi.mock('node:fs/promises', async (original) => ({
  ...(await original<object>()),
  access: async () => {}
}))
vi.mock('../../../../../shared/app-lifecycle/app-environment', () => ({
  getAppEnvironment: () => ({ getAppPath: () => '/app' })
}))
vi.mock('../../../../wsl/execution/relay-bundle-paths', () => ({
  relayBundleCandidates: () => ['/bundle']
}))
vi.mock('../../../../native-chat/transcript-filesystem/wsl-transcript-running-admission', () => ({
  admitWslTranscriptPath: async () => {}
}))
vi.mock('../../../../wsl/execution/wsl-runner', () => ({ runWslProcess: vi.fn() }))

it('serves listing immediately while exports share preparation and retry with the rollout path', async () => {
  const guestPath = '/home/me/.codex/sessions/rollout.jsonl'
  const releaseProbe = Promise.withResolvers<void>()
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  Object.defineProperty(process, 'platform', { value: 'win32' })
  try {
    vi.mocked(runWslProcess).mockImplementation(async (spec) => {
      let stdout: string
      if (spec.script) {
        await releaseProbe.promise
        stdout = spec.args?.includes(guestPath) ? 'present' : ''
      } else if (spec.program === 'wslpath') {
        stdout = '/mnt/reader'
      } else if (spec.program === 'node') {
        stdout = '/bin/node'
      } else {
        throw new Error('Unexpected guest operation')
      }
      return { code: 0, stdout, stderr: '', environmentResolved: true, timedOut: false }
    })
    const roots = [String.raw`\\wsl.localhost\Ubuntu\home\me`]
    const [listing] = await prepareOpenCodeWslReaders(roots)
    expect(listing.error).toBeTruthy()
    const ready = waitForOpenCodeWslReader('Ubuntu', guestPath)
    const controller = new AbortController()
    const cancelled = waitForOpenCodeWslReader('Ubuntu', guestPath, controller.signal)
    controller.abort(new Error('Export cancelled'))
    await expect(cancelled).rejects.toThrow('Export cancelled')
    expect(await prepareOpenCodeWslReaders(roots)).toEqual([listing])
    releaseProbe.resolve()
    await expect(ready).resolves.toEqual({
      distro: 'Ubuntu',
      executable: '/bin/node',
      readerPath: '/mnt/reader'
    })
  } finally {
    releaseProbe.resolve()
    Object.defineProperty(process, 'platform', platform)
  }
})
