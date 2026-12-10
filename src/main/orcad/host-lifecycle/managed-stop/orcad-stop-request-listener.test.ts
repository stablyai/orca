import { existsSync } from 'node:fs'
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ORCAD_STOP_REQUEST_FILENAME } from '../../../../shared/remote-runtime/orcad-lifecycle/orcad-stop-request'
import {
  installOrcadStopRequestListeners,
  type OrcadStopRequestListener
} from './orcad-stop-request-listener'

// Root and Windows ignore POSIX mode bits.
const modeBitsEnforced = process.platform !== 'win32' && process.getuid?.() !== 0

describe('installOrcadStopRequestListeners install-root stop file', () => {
  let root: string
  let listener: OrcadStopRequestListener | null = null

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'orcad-stop-request-'))
  })

  afterEach(async () => {
    listener?.close()
    listener = null
    vi.restoreAllMocks()
    await chmod(root, 0o755)
    await rm(root, { recursive: true, force: true })
  })

  it('consumes a stop file in a writable install root', async () => {
    const onRequest = vi.fn()
    listener = installOrcadStopRequestListeners(onRequest, {
      installRoot: root,
      pollIntervalMs: 10
    })
    expect(onRequest).not.toHaveBeenCalled()
    const request = join(root, ORCAD_STOP_REQUEST_FILENAME)
    await writeFile(request, '')
    await vi.waitFor(() => expect(onRequest).toHaveBeenCalledTimes(1))
    expect(existsSync(request)).toBe(false)
  })

  it.runIf(modeBitsEnforced)('does not watch a read-only install root', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    // A file there cannot be unlinked; macOS answers ENOENT for a missing one in any folder.
    await writeFile(join(root, ORCAD_STOP_REQUEST_FILENAME), '')
    await chmod(root, 0o555)
    const onRequest = vi.fn()
    listener = installOrcadStopRequestListeners(onRequest, {
      installRoot: root,
      pollIntervalMs: 10
    })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(onRequest).not.toHaveBeenCalled()
    expect(error).not.toHaveBeenCalled()
  })
})
