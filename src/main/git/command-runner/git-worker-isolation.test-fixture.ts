import { execFileCapture } from './process-capture/exec-file-capture'
import { gitExecFileAsync } from './git-exec-file'
import { installElectronWindowsGitWorkerHost } from '../../host/electron-windows-git-worker-host'
import { spawnProcess } from '@orca/process-host'
import { app } from 'electron'
import assert from 'node:assert/strict'

const lateOutput = `
  const tail = require('node:child_process').spawn(
    process.execPath,
    ['-e', 'setTimeout(() => process.stdout.write("late Git output"), 750)'],
    { stdio: ['ignore', 1, 'ignore'], detached: true, windowsHide: true }
  );
  tail.unref();
  process.stdout.write(process.ppid + '\\n');
`

async function probe(): Promise<void> {
  const [, , node, userData] = process.argv
  app.setPath('userData', userData)
  await app.whenReady()
  if (process.env.ORCA_GIT_ISOLATION_BASELINE !== '1') {
    installElectronWindowsGitWorkerHost()
  }

  const options = { cwd: process.cwd(), admissionTier: 'status' as const, timeoutMsForTest: 8_000 }
  const start = performance.now()
  const version = await gitExecFileAsync(['--version'], options)
  assert.match(version.stdout, /^git version /)
  const coldMs = performance.now() - start
  const warmStart = performance.now()
  await gitExecFileAsync(['--version'], options)
  if (process.env.ORCA_MEASURE_WINDOWS_GIT_STARTUP === '1') {
    process.stdout.write(
      `Windows Git --version cold=${coldMs.toFixed(1)}ms warm=${(performance.now() - warmStart).toFixed(1)}ms\n`
    )
  }

  const agents: { child: ReturnType<typeof spawnProcess>; closed: Promise<void> }[] = []
  const pending = Promise.all(
    Array.from({ length: 3 }, () =>
      execFileCapture(node, ['-e', lateOutput], { workerRoute: 'git', timeout: 8_000 })
    )
  )
  void pending.catch(() => {})
  try {
    await new Promise<void>((resolve) => setImmediate(resolve))
    for (let i = 0; i < 6; i++) {
      const child = spawnProcess({
        program: node,
        args: ['-e', 'process.stdin.resume()'],
        stdio: ['pipe', 'ignore', 'ignore']
      })
      child.on('error', () => {})
      agents.push({ child, closed: new Promise((resolve) => child.once('close', () => resolve())) })
    }

    const results = await pending
    const ownerPid = Number(String(results[0].stdout).split('\n')[0])
    assert.ok(ownerPid > 0)
    assert.notEqual(ownerPid, process.pid, 'Git worker shares the agent-launch process')
    for (const result of results) {
      assert.deepEqual(result, { stdout: `${ownerPid}\nlate Git output`, stderr: '' })
    }
    assert.equal(
      agents.filter(
        ({ child }) => child.pid && child.exitCode === null && child.signalCode === null
      ).length,
      6
    )
    process.stdout.write('Git EOF observed with all six agents alive\n')
  } finally {
    for (const { child } of agents) {
      child.stdin?.end()
    }
    await Promise.all(agents.map(({ closed }) => closed))
  }
}

void probe().then(
  () => app.quit(),
  (error: unknown) => {
    console.error(error)
    app.exit(1)
  }
)
