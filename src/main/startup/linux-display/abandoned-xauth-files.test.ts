import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { processNamespaceToken, xauthFileName } from './abandoned-xauth-files'
import {
  createVirtualDisplayAuthFile,
  removeAbandonedVirtualDisplayAuthFiles
} from './xvfb-xauthority'

const cleanups: (() => void)[] = []

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()!()
  }
})

function startHolder(authFile: string): ChildProcess {
  const holder = spawn(
    process.execPath,
    ['-e', 'setInterval(() => {}, 1000)', '--', '-auth', authFile],
    {
      stdio: 'ignore'
    }
  )
  cleanups.push(() => holder.kill('SIGKILL'))
  return holder
}

describe.skipIf(process.platform !== 'linux')('abandoned Xauthority files', () => {
  it('removes a file only once its creator and every process naming it are gone', async () => {
    const runtimeDir = mkdtempSync(join(tmpdir(), 'orca-xauth-sweep-'))
    cleanups.push(() => rmSync(runtimeDir, { recursive: true, force: true }))
    const env = { XDG_RUNTIME_DIR: runtimeDir }
    const authDir = join(runtimeDir, 'orca-xvfb')
    mkdirSync(authDir, { mode: 0o700 })
    const exitedPid = spawnSync(process.execPath, ['-e', '']).pid
    const write = (token: string | null): string => {
      const file = join(authDir, xauthFileName(99, token, exitedPid))
      writeFileSync(file, 'cookie', { mode: 0o600 })
      return file
    }
    const abandoned = write(processNamespaceToken())
    const inUse = write(processNamespaceToken())
    const otherNamespace = write('0123456789ab')
    const liveCreator = createVirtualDisplayAuthFile(99, env)
    const holder = startHolder(inUse)

    await removeAbandonedVirtualDisplayAuthFiles(liveCreator, env)
    expect([abandoned, inUse, otherNamespace, liveCreator].map((file) => existsSync(file))).toEqual(
      [false, true, true, true]
    )

    holder.kill('SIGKILL')
    await once(holder, 'exit')
    await removeAbandonedVirtualDisplayAuthFiles(liveCreator, env)
    expect([inUse, otherNamespace, liveCreator].map((file) => existsSync(file))).toEqual([
      false,
      true,
      true
    ])
  })
})
