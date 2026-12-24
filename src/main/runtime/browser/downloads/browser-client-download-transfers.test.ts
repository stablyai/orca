import { expect, it, vi } from 'vitest'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { BrowserClientDownloadTransferStore } from './browser-client-download-transfers'

vi.mock('../../../ssh/targets/ssh-target-registry', () => ({
  getRegisteredSshState: (targetId: string) =>
    targetId === 'mac' ? { remotePlatform: 'darwin' } : undefined
}))

async function commitDownload(
  expectedExecutionHostId: ExecutionHostId,
  filename: string,
  existing: readonly string[] = []
): Promise<string> {
  const sshTargetId = expectedExecutionHostId.startsWith('ssh:')
    ? expectedExecutionHostId.slice('ssh:'.length)
    : undefined
  const store = new BrowserClientDownloadTransferStore({
    pinWorkspaceHost: async () => ({
      expectedExecutionHostId,
      ...(sshTargetId ? { expectedSshTargetId: sshTargetId } : {})
    }),
    writeChunk: async () => {},
    commit: async () => {},
    remove: async () => {},
    exists: async ({ relativePath }) => existing.includes(relativePath)
  })
  const commit = await store.accept({
    transferId: 't-1',
    browserPageId: 'page-1',
    pageHostGeneration: 1,
    workspaceId: 'ws-1',
    filename,
    contentBase64: 'AA==',
    offset: 0,
    final: true,
    platform: 'darwin'
  })
  return commit?.workspaceRelativePath ?? ''
}

it("fits a download to its workspace host's filesystem, or to 255 bytes when that OS is unknown", async () => {
  const name = `${'文'.repeat(120)}.pdf`
  expect(await commitDownload('local', name)).toBe(`.orca/browser-downloads/${name}`)
  expect(await commitDownload('ssh:mac', name)).toBe(`.orca/browser-downloads/${name}`)
  expect(await commitDownload('ssh:box', name)).toBe(
    `.orca/browser-downloads/${'文'.repeat(83)}.pdf`
  )
  expect(await commitDownload('runtime:env', name)).toBe(
    `.orca/browser-downloads/${'文'.repeat(83)}.pdf`
  )
  expect(
    await commitDownload('ssh:box', name, [`.orca/browser-downloads/${'文'.repeat(83)}.pdf`])
  ).toBe(`.orca/browser-downloads/${'文'.repeat(82)} (1).pdf`)
})
