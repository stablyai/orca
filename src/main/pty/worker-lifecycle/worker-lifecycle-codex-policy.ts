import { runProcess } from '@orca/process-host'
import { runCodexAppServerSession } from '../../codex/app-server/codex-app-server-session'
import type { WorkerLifecycleCodexLaunchInput } from './worker-lifecycle-codex-launch'
import { validateWorkerLifecyclePolicySnapshot } from './worker-lifecycle-policy-snapshot'

/** No thread or turn is started; ordinary Codex startup may maintain its auth/state caches. */
export async function assertWorkerLifecycleCodexPolicy(
  input: Parameters<WorkerLifecycleCodexLaunchInput['assertPolicySupported']>[0]
): Promise<void> {
  const failure = () => new Error('Worker lifecycle requires a supported unmanaged Codex policy.')
  try {
    const version = await runProcess({
      program: input.codexNativePath,
      args: ['--version'],
      env: input.env,
      cwd: input.cwd,
      timeoutMs: 5_000,
      maxOutputBytes: 4096,
      killOnOutputLimit: true
    })
    if (
      version.code !== 0 ||
      version.timedOut ||
      version.outputTruncated ||
      version.stdout.trim() !== 'codex-cli 0.172.0'
    ) {
      throw failure()
    }
    const env = Object.fromEntries(
      Object.entries(input.env).filter((entry): entry is [string, string] => entry[1] !== undefined)
    )
    await runCodexAppServerSession(
      {
        command: input.codexNativePath,
        args: [...input.probeArgs],
        cwd: input.cwd,
        cliPath: null,
        env: { ...env, CODEX_INTERNAL_APP_SERVER_REMOTE_CONTROL_DISABLED: '1' },
        envToDelete: Object.keys(process.env).filter(
          (key) =>
            key !== 'CODEX_INTERNAL_APP_SERVER_REMOTE_CONTROL_DISABLED' &&
            input.env[key] === undefined
        ),
        timeoutMs: 20_000,
        treeKillOnFinish: true
      },
      async (rpc) => {
        const configuration = await rpc.request(
          'config/read',
          { cwd: input.cwd, includeLayers: true },
          { timeoutMs: 10_000 }
        )
        const requirements = await rpc.request('configRequirements/read', {}, { timeoutMs: 5_000 })
        await validateWorkerLifecyclePolicySnapshot(configuration, requirements, input.configPaths)
      }
    )
  } catch {
    throw failure()
  }
}
