import { expect, it, vi } from 'vitest'
import { buildWslCapturedLoginShellCommand } from '../../../shared/shell/wsl/wsl-login-shell-command'
import { gitExecFileAsyncBuffer } from './git-exec-file-buffer'
const fence = buildWslCapturedLoginShellCommand('git')
vi.mock('./host-routing/wsl-drive-checkout-git-routing', () => ({
  pendingWslDriveCheckoutGitRouting: () => {
    throw new Error('unexpected drive probe')
  }
}))
vi.mock('./host-routing/git-command-resolution', () => ({
  pendingWslDirectGitReadEnvironment: () => null,
  resolveGitCommand: () => ({
    binary: 'wsl.exe',
    args: [],
    wsl: { distro: 'Ubuntu' },
    captured: fence,
    termination: { group: true }
  })
}))
vi.mock('./process-capture/exec-file-capture', () => ({
  execFileCaptureToTermination: async (
    _bin: string,
    _args: string[],
    options: { onChildTerminated: () => void; maxBuffer: number },
    termination: { group: boolean }
  ) => {
    options.onChildTerminated()
    if (!termination.group) {
      throw new Error('lost guest barrier')
    }
    const stdout = Buffer.concat([
      Buffer.from(`banner${fence.beginMarker}`),
      Buffer.from([255, 0, 128]),
      Buffer.from(fence.endMarker)
    ])
    if (stdout.length > options.maxBuffer) {
      throw new Error('overflow')
    }
    return { stdout }
  }
}))
it('measures only fenced bytes while retaining termination for binary plugin reads', async () => {
  const options = {
    cwd: process.cwd(),
    terminationBarrier: true,
    skipWslDriveCheckoutProbe: true
  } as const
  const read = (maxBuffer: number) =>
    gitExecFileAsyncBuffer(['cat-file', '--batch'], { ...options, maxBuffer })
  expect((await read(3)).stdout).toEqual(Buffer.from([255, 0, 128]))
  await expect(read(2)).rejects.toMatchObject({ code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' })
})
