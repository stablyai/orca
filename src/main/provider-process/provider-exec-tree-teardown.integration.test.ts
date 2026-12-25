import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import {
  closeSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  writeFileSync
} from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Duplex, PassThrough, type Readable } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { codexAppServerExitFacts } from '../codex/app-server/codex-app-server-exit-error'
import { codexSharedServerProblemFacts } from '../codex/app-server/shared-servers/codex-shared-server-problem-facts'
import { providerRelayExit } from '../daemon/provider-relay/provider-relay-detached-cap'
import {
  EMPTY_RELAY_ATTACH,
  fakeProviderRelayChannel
} from '../provider-relay/fake-provider-relay-channel.test-fixture'
import { relayedManagedProcess } from '../provider-relay/relayed-managed-process'
import { RelayedProviderChild } from '../provider-relay/relayed-provider-child'
import { DirectProviderChild } from './direct-provider-child'
import { pipeDirectProviderInput } from './direct-provider-input'
import {
  spawnManagedProviderProcess,
  type ManagedProviderProcess
} from './managed-provider-process'
import { awaitProviderChildSpawn } from './provider-child'

const SOURCE = resolve(__dirname, '../../../native/provider-exec/provider-exec.c')

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function socket(stream: unknown): Duplex {
  if (!(stream instanceof Duplex)) {
    throw new Error('provider exec fd is not a socket')
  }
  return stream
}

function readLine(stream: Readable): Promise<string> {
  return new Promise((done, fail) => {
    let text = ''
    const onData = (chunk: Buffer): void => {
      text += chunk.toString()
      if (text.includes('\n')) {
        stream.off('data', onData)
        done(text.slice(0, text.indexOf('\n')))
      }
    }
    stream.on('data', onData)
    stream.once('error', fail)
  })
}

describe.skipIf(process.platform !== 'darwin' && process.platform !== 'linux')(
  'provider exec tree teardown',
  () => {
    let dir = ''
    let exec: ChildProcess | undefined
    let outsider: ChildProcess | undefined
    let managed: ManagedProviderProcess | undefined

    // Signalled only through handles: a bare PID may already belong to another process. Every
    // process the CLI starts expires by itself if the watcher fails to stop it.
    afterEach(async () => {
      exec?.kill('SIGKILL')
      outsider?.kill('SIGKILL')
      await managed?.close()
      managed = undefined
      await rm(dir, { recursive: true, force: true })
    })

    it('stops a tool that left the CLI session, and nothing it cannot prove is the chat’s', async () => {
      dir = await mkdtemp(join(tmpdir(), 'provider-exec-tree-'))
      const binary = join(dir, 'orca-provider-exec')
      execFileSync(process.platform === 'darwin' ? 'clang' : 'cc', [
        '-std=c11',
        '-O2',
        SOURCE,
        '-o',
        binary
      ])
      // The tool shell takes its own session and exits, orphaning a tagged tool, an untagged one,
      // and a tagged one standing in for an app `open -a` started as a LaunchServices job.
      const tool = `echo $$ > ${dir}/s; '${process.execPath}' -e 'setTimeout(() => {}, 30000)' & echo $! > ${dir}/a; env -u ORCA_PROVIDER_TREE sleep 30 & echo $! > ${dir}/b; XPC_SERVICE_NAME=application.com.test.fake.123 '${process.execPath}' -e 'setTimeout(() => {}, 30000)' & echo $! > ${dir}/c`
      const cli = `require('child_process').spawn('/bin/sh', ['-c', ${JSON.stringify(tool)}], { detached: true, stdio: 'ignore' }).unref(); setTimeout(() => {}, 30000)`
      exec = spawn(
        binary,
        [
          '--cli-input-fd7',
          '1',
          '1000',
          'session',
          'stdin-end-and-sigterm',
          '--',
          process.execPath,
          '-e',
          cli
        ],
        {
          // Orca opened from the Dock runs as an app job; its own tools must still be reaped.
          env: {
            ...process.env,
            ELECTRON_RUN_AS_NODE: '1',
            XPC_SERVICE_NAME: 'application.com.stablyai.orca.111.222'
          },
          stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe', 'pipe', 'pipe', 'pipe']
        }
      )
      const [owner, gate, status] = exec.stdio.slice(3, 6).map(socket)
      await readLine(status)
      gate.write('g\n')

      outsider = spawn('sleep', ['1000'], { detached: true, stdio: 'ignore' })
      await vi.waitFor(() => expect(readFileSync(join(dir, 'c'), 'utf8').trim()).not.toBe(''), {
        timeout: 5000
      })
      const tools = ['a', 'b', 'c'].map((name) => Number(readFileSync(join(dir, name), 'utf8')))
      expect(tools.every(alive)).toBe(true)
      // Only once the tool shell is gone are its tools orphans with no live ancestry.
      const shell = Number(readFileSync(join(dir, 's'), 'utf8'))
      await vi.waitFor(() => expect(alive(shell)).toBe(false), { timeout: 5000 })

      const completion = readLine(owner)
      owner.write('term\n')
      expect(await completion).toBe('group-absent')
      // A killed orphan stays a zombie until init reaps it.
      // Linux's subreaper proves the untagged orphan is the chat's. On macOS only the tag would,
      // and a tag never vouches for the rest of its session or for an app run as a job of its own.
      const stopped = process.platform === 'darwin' ? [tools[0]] : tools
      await expect.poll(() => stopped.some(alive), { timeout: 2000 }).toBe(false)
      expect(alive(tools[1])).toBe(process.platform === 'darwin')
      expect(alive(tools[2])).toBe(process.platform === 'darwin')
      expect(outsider.exitCode).toBeNull()
      expect(alive(outsider.pid!)).toBe(true)
    })

    it.skipIf(process.platform !== 'linux')(
      'closes inherited descriptors above fd 7 in subreaper, watcher, and CLI leader on Linux',
      async () => {
        dir = await mkdtemp(join(tmpdir(), 'provider-exec-fds-'))
        const binary = join(dir, 'orca-provider-exec')
        execFileSync('cc', ['-std=c11', '-O2', SOURCE, '-o', binary])
        const leakedPath = join(dir, 'profile-lock.db')
        writeFileSync(leakedPath, 'lock')
        const leakedFd = openSync(leakedPath, 'r')
        const targetsOf = (pid: number): string[] =>
          readdirSync(`/proc/${pid}/fd`).flatMap((entry) => {
            try {
              return [readlinkSync(`/proc/${pid}/fd/${entry}`)]
            } catch {
              return []
            }
          })
        try {
          const inspectLeader =
            "const fs=require('node:fs');console.log(JSON.stringify(fs.readdirSync('/proc/self/fd').flatMap(f=>{try{return[fs.readlinkSync('/proc/self/fd/'+f)]}catch{return[]}})))"
          exec = spawn(
            binary,
            [
              '--cli-input-fd7',
              '100',
              '1000',
              'one-shot',
              'stdin-end',
              '--',
              process.execPath,
              '-e',
              inspectLeader
            ],
            {
              env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
              // Pass leakedFd at fd 8 (above INPUT_FD=7) so libuv dup2s it without FD_CLOEXEC.
              stdio: ['ignore', 'pipe', 'ignore', 'pipe', 'pipe', 'pipe', 'pipe', 'pipe', leakedFd]
            }
          )
          const [owner, gate, status] = exec.stdio.slice(3, 6).map(socket)
          const stdoutLine = readLine(exec.stdout!)
          const { watcherPid }: { leaderPid: number; watcherPid: number } = JSON.parse(
            await readLine(status)
          )
          expect(targetsOf(exec.pid!)).not.toContain(leakedPath)
          expect(targetsOf(watcherPid)).not.toContain(leakedPath)
          gate.write('g\n')
          const leaderTargets: string[] = JSON.parse(await stdoutLine)
          expect(leaderTargets).not.toContain(leakedPath)
          owner.destroy()
        } finally {
          closeSync(leakedFd)
        }
      }
    )

    it('records watcher-lost on DirectProviderChild and preserves it through relay exit without setting ownerLost', async () => {
      dir = await mkdtemp(join(tmpdir(), 'provider-exec-watcher-lost-'))
      const binary = join(dir, 'orca-provider-exec')
      execFileSync(process.platform === 'darwin' ? 'clang' : 'cc', [
        '-std=c11',
        '-O2',
        SOURCE,
        '-o',
        binary
      ])
      managed = spawnManagedProviderProcess(
        {
          command: process.execPath,
          args: ['-e', "process.stdin.resume(); process.stdin.on('end', () => process.exit(0))"],
          cwd: dir
        },
        { site: 'watcher-lost-test', allowHost: false, ownerExecutable: binary }
      )
      await awaitProviderChildSpawn(managed.child)
      expect(managed.child).toBeInstanceOf(DirectProviderChild)
      expect(managed.child.watcherPid).toBeTypeOf('number')

      process.kill(managed.child.watcherPid!, 'SIGKILL')
      await managed.exitPromise

      expect(managed.child.inputAtExit).toBe('watcher-lost')
      expect(managed.exitStatus).toMatchObject({
        code: 0,
        signal: null,
        inputAtExit: 'watcher-lost'
      })
      expect(managed.exitStatus?.ownerLost).toBeUndefined()
      expect(managed.rootExitObserved).toBe(true)

      const relayWire = providerRelayExit(managed.exitStatus!, null, null, false)
      expect(relayWire.inputAtExit).toBe('watcher-lost')
      expect(relayWire.ownerLost).toBeUndefined()

      const relay = fakeProviderRelayChannel({ attach: async () => EMPTY_RELAY_ATTACH })
      const relayedChild = new RelayedProviderChild({
        channel: relay.channel,
        relayId: 'r-watcher-lost',
        pid: managed.child.pid!,
        policy: () => ({ idleStopMs: null, markers: [] })
      })
      await relayedChild.start(0)
      const relayed = relayedManagedProcess(relayedChild)
      relay.sink().exit(relayWire)
      await relayed.exitPromise

      expect(relayed.exitStatus).toMatchObject({
        code: 0,
        signal: null,
        inputAtExit: 'watcher-lost'
      })
      expect(relayed.exitStatus?.ownerLost).toBeUndefined()
      expect(relayed.rootExitObserved).toBe(true)

      const exit = codexAppServerExitFacts(relayed, false, undefined)
      const { props } = codexSharedServerProblemFacts(null, 'running', { exit })
      expect(props).toMatchObject({ error_class: 'exit_code', exit_cause: 'watcher_lost' })

      const endedInput = pipeDirectProviderInput(
        new PassThrough(),
        new PassThrough(),
        () => {},
        () => {}
      )
      endedInput.end(false)
      expect(endedInput.end(true)).toBeUndefined()
      endedInput.release()
    })
  }
)
