import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Duplex, type Readable } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readProviderDetachedJobs } from './provider-detached-jobs'
import type { ManagedProviderProcess } from './managed-provider-process'
// Loaded up front: the code under test imports it lazily, and a cold load outlasts the wait.
import './managed-provider-process'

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

    async function buildProviderExec(): Promise<string> {
      dir = await mkdtemp(join(tmpdir(), 'provider-exec-tree-'))
      const binary = join(dir, 'orca-provider-exec')
      execFileSync(process.platform === 'darwin' ? 'clang' : 'cc', [
        '-std=c11',
        '-O2',
        SOURCE,
        '-o',
        binary
      ])
      return binary
    }

    async function startCli(binary: string, cli: string, launcher: string[] = []) {
      exec = spawn(
        binary,
        [
          '--cli-input-fd7',
          '1',
          '1000',
          'session',
          'stdin-end-and-sigterm',
          '--',
          ...launcher,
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
      const { leaderPid } = JSON.parse(await readLine(status))
      gate.write('g\n')
      return { owner, leaderPid: Number(leaderPid) }
    }

    it('stops a tool that left the CLI session, and nothing it cannot prove is the chat’s', async () => {
      const binary = await buildProviderExec()
      // The tool shell takes its own session and exits, orphaning a tagged tool, an untagged one,
      // and a tagged one standing in for an app `open -a` started as a LaunchServices job.
      // The last two write their own PID, so neither still shows the tool shell's environment.
      const tool = `echo $$ > ${dir}/s; '${process.execPath}' -e 'setTimeout(() => {}, 30000)' & echo $! > ${dir}/a; env -u ORCA_PROVIDER_TREE /bin/sh -c 'echo $$ > ${dir}/b; exec sleep 30' & XPC_SERVICE_NAME=application.com.test.fake.123 '${process.execPath}' -e 'require("fs").writeFileSync("${dir}/c", String(process.pid)); setTimeout(() => {}, 30000)' &`
      const cli = `require('child_process').spawn('/bin/sh', ['-c', ${JSON.stringify(tool)}], { detached: true, stdio: 'ignore' }).unref(); setTimeout(() => {}, 30000)`
      const { owner } = await startCli(binary, cli)

      outsider = spawn('sleep', ['1000'], { detached: true, stdio: 'ignore' })
      const tools = await vi.waitFor(
        () => {
          const pids = ['a', 'b', 'c'].map((name) => Number(readFileSync(join(dir, name), 'utf8')))
          expect(pids.every((pid) => pid > 0)).toBe(true)
          return pids
        },
        { timeout: 5000 }
      )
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

    it('reports a job running on its own only once its own shell is gone, until the stop ends it', async () => {
      const binary = await buildProviderExec()
      // Setting a title wipes a process's arguments, which macOS keeps next to its environment.
      const job = `'${process.execPath}' -e 'process.title = "job"; require("fs").writeFileSync("${dir}/job", String(process.pid)); setTimeout(() => {}, 30000)'`
      // A tool server the CLI still holds stays its child; the job's shell exits when told to.
      const cli = `process.title = 'pi'; const { spawn } = require('child_process'); spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { detached: true, stdio: 'ignore' }); spawn('/bin/sh', ['-c', ${JSON.stringify(`nohup ${job} & while [ ! -e ${dir}/leave ]; do sleep 0.05; done`)}], { detached: true, stdio: 'ignore' }); setTimeout(() => {}, 30000)`
      const { owner, leaderPid } = await startCli(binary, cli)
      await vi.waitFor(() => expect(readFileSync(join(dir, 'job'), 'utf8').trim()).not.toBe(''), {
        timeout: 5000
      })
      expect(await readProviderDetachedJobs(leaderPid, binary)).toBe('none')
      writeFileSync(join(dir, 'leave'), '')
      await vi.waitFor(
        async () => expect(await readProviderDetachedJobs(leaderPid, binary)).toBe('running'),
        { timeout: 5000 }
      )

      const completion = readLine(owner)
      owner.write('term\n')
      expect(await completion).toBe('group-absent')
      const jobPid = Number(readFileSync(join(dir, 'job'), 'utf8'))
      await expect.poll(() => alive(jobPid), { timeout: 2000 }).toBe(false)
      expect(await readProviderDetachedJobs(leaderPid, binary)).toBe('none')
    })

    // Linux finds jobs by ancestry, so only macOS can lose track of them.
    it.runIf(process.platform === 'darwin')(
      'is unsure about its own CLI once the tag is lost, and never about another process',
      async () => {
        const binary = await buildProviderExec()
        const cli = `require('fs').writeFileSync('${dir}/ready', 'y'); setTimeout(() => {}, 30000)`
        const { leaderPid } = await startCli(binary, cli, ['env', '-u', 'ORCA_PROVIDER_TREE'])
        await vi.waitFor(() => expect(readFileSync(join(dir, 'ready'), 'utf8')).toBe('y'), {
          timeout: 5000
        })
        expect(await readProviderDetachedJobs(leaderPid, binary)).toBe('unknown')
        outsider = spawn('sleep', ['30'], { stdio: 'ignore' })
        expect(await readProviderDetachedJobs(outsider.pid, binary)).toBe('none')
      }
    )

    it('lets go of a day-old job, and of nothing when the read fails', async () => {
      dir = await mkdtemp(join(tmpdir(), 'provider-exec-tree-'))
      const answer = (script: string) => {
        writeFileSync(join(dir, 'helper'), `#!/bin/sh\n${script}\n`, { mode: 0o755 })
        return readProviderDetachedJobs(1234, join(dir, 'helper'))
      }
      expect(await answer('echo 86399')).toBe('running')
      expect(await answer('echo 86400')).toBe('none')
      expect(await answer('exit 71')).toBe('unknown')
      expect(await answer('echo unknown 86399')).toBe('unknown')
      expect(await answer('echo unknown 86400')).toBe('none')
      // A helper from before the question, or gone with its version, closes as it always did.
      expect(await answer('exit 64')).toBe('none')
      expect(await readProviderDetachedJobs(1234, join(dir, 'gone'))).toBe('none')
    })
  }
)
