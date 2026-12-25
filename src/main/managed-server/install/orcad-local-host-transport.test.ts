import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  forceTerminateProcessTree,
  type forceTerminateProcessTree as ForceTerminate
} from '@orca/process-host/process-tree-termination'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { execCommand } from '../../ssh/remote-exec/remote-exec-command'
import { createLocalOrcadHostTransport } from './orcad-local-host-transport'

vi.mock('@orca/process-host/process-tree-termination', async (importOriginal) => {
  const api = await importOriginal<{ forceTerminateProcessTree: typeof ForceTerminate }>()
  return { ...api, forceTerminateProcessTree: vi.fn(api.forceTerminateProcessTree) }
})

const tempDirs: string[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

describe.skipIf(process.platform === 'win32')('createLocalOrcadHostTransport', () => {
  it('terminates a descendant that ignores TERM and closes its inherited pipes', async () => {
    const root = await makeTempDir('orca-local-group-')
    const transport = createLocalOrcadHostTransport()
    const ready = join(root, 'ready')
    const script = `process.on('SIGTERM', () => {}); require('node:fs').writeFileSync(${JSON.stringify(ready)}, String(process.pid)); setTimeout(() => {}, 8000)`
    const channel = await transport.exec(
      `${quotePosixShell(process.execPath)} -e ${quotePosixShell(script)} </dev/null >/dev/null 2>&1 & wait`
    )
    const closed = new Promise<void>((resolve) => channel.once('close', () => resolve()))
    const joined = Promise.withResolvers<void>()
    const permitClose = Promise.withResolvers<void>()
    const terminate = vi.mocked(forceTerminateProcessTree).getMockImplementation()!
    vi.mocked(forceTerminateProcessTree).mockImplementationOnce(async (child) => {
      const quiet = await terminate(child)
      joined.resolve()
      await permitClose.promise
      return quiet
    })
    let childPid: number
    try {
      childPid = await vi.waitFor(async () => Number(await readFile(ready, 'utf8')))
    } finally {
      channel.close()
      try {
        await Promise.race([
          joined.promise,
          closed.then(() => {
            throw new Error('Channel closed before process-group quiescence')
          })
        ])
      } finally {
        permitClose.resolve()
      }
      await closed
    }
    // A Linux container's init may keep an exited orphan as a zombie.
    await vi.waitFor(async () =>
      expect(await execCommand(transport, `ps -o stat= -p ${childPid} || true`)).toMatch(
        /^\s*(?:Z\S*)?\s*$/
      )
    )
  })
})
