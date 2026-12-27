// Perf contract for STA-31773 (#75741): zero sync fs during Windows Pi availability/launch resolution, and no shim reads in chatProgram.resolve.
import type * as Fs from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const io = vi.hoisted(
  (): {
    tracking: boolean
    syncCalls: { method: string; path: string }[]
    asyncReadFiles: string[]
  } => ({
    tracking: false,
    syncCalls: [],
    asyncReadFiles: []
  })
)

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof Fs>()
  const wrapped: Record<string, unknown> = { ...actual }
  for (const method of [
    'statSync',
    'lstatSync',
    'existsSync',
    'accessSync',
    'readFileSync',
    'realpathSync',
    'readdirSync',
    'openSync',
    'readSync'
  ] as const) {
    const fn = actual[method]
    wrapped[method] = new Proxy(fn, {
      apply(target, thisArg, argArray) {
        if (io.tracking) {
          io.syncCalls.push({ method, path: String(argArray[0] ?? '') })
        }
        return Reflect.apply(target, thisArg, argArray)
      }
    })
  }
  return { ...wrapped, default: wrapped }
})

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  const wrapped = {
    ...actual,
    readFile: new Proxy(actual.readFile, {
      apply(target, thisArg, argArray) {
        if (io.tracking) {
          io.asyncReadFiles.push(String(argArray[0] ?? ''))
        }
        return Reflect.apply(target, thisArg, argArray)
      }
    })
  }
  return { ...wrapped, default: wrapped }
})

import { resolveWindowsCmdShim } from '@orca/process-host/windows-cmd-shim-resolution'
import { npmProgNodeShim } from '../../../../packages/process-host/src/__fixtures__/windows-cmd-shim-bodies'
import { applyWindowsAppPath } from '../../../pty/environment/windows-app-path'
import { PI_RPC_RUNTIME_METADATA } from '../../rpc-runtime-metadata'
import { resolvePiRpcInvocation } from './rpc-launch-resolution'

const ORIGINAL_PLATFORM = process.platform
const tempDirs: string[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function buildOverBudgetWindowsEnv(
  userProfile: string,
  tailDirs: readonly string[]
): Record<string, string> {
  const longPath = [
    ...Array.from(
      { length: 340 },
      (_, i) => `C:\\vendor\\dir-${String(i).padStart(3, '0')}\\${'a'.repeat(80)}`
    ),
    ...tailDirs
  ].join(';')
  const env: Record<string, string> = {
    USERPROFILE: userProfile,
    PATH: '',
    PATHEXT: '.COM;.EXE'
  }
  applyWindowsAppPath(env, longPath, { platform: 'win32' })
  return env
}

function resetIo(tracking: boolean): void {
  io.syncCalls.length = 0
  io.asyncReadFiles.length = 0
  io.tracking = tracking
}

afterEach(async () => {
  resetIo(false)
  Object.defineProperty(process, 'platform', { value: ORIGINAL_PLATFORM, configurable: true })
  vi.restoreAllMocks()
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('Windows Pi shim resolution perf contract (STA-31773)', () => {
  it('performs zero sync fs calls on availability and launch resolution under a 340-dir Windows PATH', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    const tailDir = await makeTempDir('orca-pi-shim-perf-')
    const piCmd = join(tailDir, 'pi.cmd')
    await writeFile(piCmd, npmProgNodeShim('cli.js'), 'utf8')
    await writeFile(join(tailDir, 'cli.js'), 'console.log("pi")\n', 'utf8')

    const env = buildOverBudgetWindowsEnv(tailDir, [tailDir])

    resetIo(true)
    const chatResolved = await PI_RPC_RUNTIME_METADATA.chatProgram!.resolve(env, {})
    expect(chatResolved.command.toLowerCase()).toBe(piCmd.toLowerCase())
    expect(chatResolved.prefixArgs).toEqual([])
    expect(io.syncCalls).toEqual([])
    expect(io.asyncReadFiles).toEqual([])

    const launchResolved = await PI_RPC_RUNTIME_METADATA.launchCheck!.resolveLaunch(env, {})
    expect(launchResolved.command.toLowerCase()).toBe(piCmd.toLowerCase())
    expect(io.syncCalls).toEqual([])
    expect(io.asyncReadFiles).toContain(piCmd)

    const invocation = await resolvePiRpcInvocation({
      accountDir: join(tailDir, '.pi', 'agent'),
      resolveEnvironment: async () => env
    })
    expect(invocation.command.toLowerCase()).toBe(piCmd.toLowerCase())
    expect(io.syncCalls).toEqual([])

    // Positive control: prove sync shim calls still trip the sync fs counter on this runtime.
    resolveWindowsCmdShim(piCmd, env)
    expect(io.syncCalls.some((call) => call.method === 'statSync')).toBe(true)
  })

  it.skipIf(process.platform !== 'win32')(
    'unwraps tail-PATH Windows pi.cmd to tail node.exe asynchronously with zero sync fs calls',
    async () => {
      const shimDir = await makeTempDir('orca-pi-shim-win-')
      const nodeTailDir = await makeTempDir('orca-pi-node-tail-')
      const piCmd = join(shimDir, 'pi.cmd')
      const cliJs = join(shimDir, 'cli.js')
      const nodeExe = join(nodeTailDir, 'node.exe')
      await writeFile(piCmd, npmProgNodeShim('cli.js'), 'utf8')
      await writeFile(cliJs, 'console.log("pi")\n', 'utf8')
      await writeFile(nodeExe, '', 'utf8')

      const env = buildOverBudgetWindowsEnv(shimDir, [shimDir, nodeTailDir])

      resetIo(true)
      const chatResolved = await PI_RPC_RUNTIME_METADATA.chatProgram!.resolve(env, {})
      expect(chatResolved.command.toLowerCase()).toBe(piCmd.toLowerCase())
      expect(chatResolved.prefixArgs).toEqual([])
      expect(io.syncCalls).toEqual([])
      expect(io.asyncReadFiles).toEqual([])

      const launchResolved = await PI_RPC_RUNTIME_METADATA.launchCheck!.resolveLaunch(env, {})
      expect(launchResolved.command.toLowerCase()).toBe(nodeExe.toLowerCase())
      expect(launchResolved.prefixArgs.map((arg) => arg.toLowerCase())).toEqual([
        cliJs.toLowerCase()
      ])
      expect(io.syncCalls).toEqual([])
      expect(io.asyncReadFiles).toContain(piCmd)

      const invocation = await resolvePiRpcInvocation({
        accountDir: join(shimDir, '.pi', 'agent'),
        resolveEnvironment: async () => env
      })
      expect(invocation.command.toLowerCase()).toBe(nodeExe.toLowerCase())
      expect(invocation.prefixArgs.map((arg) => arg.toLowerCase())).toEqual([cliJs.toLowerCase()])
      expect(io.syncCalls).toEqual([])

      resetIo(false)
      await rm(nodeExe, { force: true })
      resetIo(true)
      const missingNodeResolved = await PI_RPC_RUNTIME_METADATA.launchCheck!.resolveLaunch(env, {})
      expect(missingNodeResolved.command.toLowerCase()).toBe(piCmd.toLowerCase())
      expect(missingNodeResolved.prefixArgs).toEqual([])
      expect(io.syncCalls).toEqual([])
    }
  )
})
