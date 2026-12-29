import { afterEach, expect, it, vi } from 'vitest'
import { createWebRuntimeFilePreviewGrant } from './web-media-preview-grant'

vi.mock('@/web/runtime/client/web-runtime-session', () => ({
  resolveEnvironment: () => ({ endpoints: [{ endpoint: 'ws://runtime.test/orca/' }] })
}))

vi.mock('@/web/runtime/client/web-runtime-calls', () => ({
  callEnvironmentEnvelope: async (_id: string, method: string) => ({
    ok: true,
    result:
      method === 'files.openMediaStream'
        ? { token: 'clip', size: 130 * 1024 * 1024 }
        : { size: 130 * 1024 * 1024 }
  })
}))

afterEach(() => {
  vi.unstubAllGlobals()
})

// A missed loopback origin breaks large previews. A broader HTTP allowance exposes file bytes.
it('streams large files on IPv6 loopback but keeps remote HTTP on the bounded download', async () => {
  const preview = createWebRuntimeFilePreviewGrant()
  const file = { environmentId: 'local', worktree: 'id:wt', relativePath: 'clip.mp4' }
  vi.stubGlobal(
    'fetch',
    async () => new Response(null, { headers: { 'content-type': 'video/mp4' } })
  )
  vi.stubGlobal('window', { location: new URL('http://[2001:db8::1]:6768/') })
  await expect(preview(file)).rejects.toThrow('Remote file is too large')
  vi.stubGlobal('window', { location: new URL('http://[::1]:6768/') })
  await expect(preview(file)).resolves.toMatchObject({
    mediaUrl: 'http://[::1]:6768/orca/media-stream/clip'
  })
})
