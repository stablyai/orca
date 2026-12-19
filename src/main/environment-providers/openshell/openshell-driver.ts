// Built-in NVIDIA OpenShell environment: one sandbox per workspace, reached over system ssh through
// `openshell ssh-proxy`. Answers the same recipe-step calls as ShellRecipeDriver so runtime records,
// SSH attach and cleanup stay on one path.
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { runProcess } from '@orca/process-host'
import type {
  EphemeralVmRecipeCleanupArgs,
  EphemeralVmRecipeCleanupResult,
  EphemeralVmRecipeContext,
  EphemeralVmRecipeLifecycleArgs,
  EphemeralVmRecipeResumeResult,
  EphemeralVmRecipeStartArgs,
  EphemeralVmRecipeStartResult
} from '../../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipe-runner'
import {
  ephemeralVmFailure,
  ephemeralVmTimeoutFailure
} from '../../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-failure-copy'
import { getEphemeralVmRecipeTimeoutSeconds } from '../../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipe-timeouts'
import {
  DEFAULT_OPENSHELL_IMAGE,
  parseOpenShellProviders,
  type OpenShellSettings
} from '../../../shared/remote-runtime/openshell/openshell-recipe'
import type { OrcaVmRecipe } from '../../../shared/workspace-setup/orca-yaml-hook-types'
import type { EphemeralVmRuntimeRecord } from '../../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtimes'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import {
  OpenShellStepError,
  QUICK_COMMAND_TIMEOUT_MS,
  SANDBOX_CREATE_TIMEOUT_MS,
  createCommandRunner,
  createStepLog,
  openShellEnv,
  readConnectedGateway,
  resolveOpenShell,
  toStepFailure
} from './openshell-command-runner'
import { ORCA_OPENSHELL_DEFAULT_POLICY } from './openshell-default-policy'
import { forgetKnownHost } from './openshell-known-hosts'
import { checkOutRepoInSandbox } from './openshell-sandbox-checkout'

export const OPENSHELL_DRIVER_ID = 'openshell'

type StepArgs<T> = Omit<T, 'recipe' | 'repoPath'>

/** Sandbox names cap at 19 characters, so a short stable hash of the instance id names it. */
export function openShellSandboxName(instanceId: string): string {
  return `orca-${createHash('sha256').update(instanceId).digest('hex').slice(0, 12)}`
}

/** The command a user runs to delete a runtime's sandbox by hand, on the gateway that created it. */
export function openShellCleanupCommand(
  runtime: Pick<EphemeralVmRuntimeRecord, 'id' | 'recipeResult' | 'provisionUserData'>
): string {
  const userData = runtime.recipeResult?.userData ?? runtime.provisionUserData ?? {}
  const name = readString(userData.resourceId) ?? openShellSandboxName(runtime.id)
  const gateway = readString(userData.gateway)
  return [
    'openshell',
    ...(gateway ? ['--gateway', quotePosixShell(gateway)] : []),
    'sandbox',
    'delete',
    quotePosixShell(name)
  ].join(' ')
}

export class OpenShellDriver {
  readonly id = OPENSHELL_DRIVER_ID

  /** The active gateway read by prepareCreate, which create then pins. */
  private preparedGateway = ''
  /** Why prepareCreate could not read it; create then stops before allocating anything. */
  private prepareFailure: unknown = null

  constructor(
    private readonly recipe: OrcaVmRecipe,
    private readonly repoPath: string,
    private readonly settings: OpenShellSettings
  ) {}

  async prepareCreate(signal?: AbortSignal): Promise<Record<string, string> | undefined> {
    const configured = this.settings.gateway.trim()
    if (configured) {
      return { gateway: configured }
    }
    try {
      const env = openShellEnv('')
      const cli = await resolveOpenShell(env, this.repoPath)
      this.preparedGateway = await readConnectedGateway(
        createCommandRunner(env, createStepLog(), signal),
        cli
      )
      return { gateway: this.preparedGateway }
    } catch (error) {
      this.prepareFailure = error
      return undefined
    }
  }

  async runCreate(
    args: StepArgs<EphemeralVmRecipeStartArgs>
  ): Promise<EphemeralVmRecipeStartResult> {
    const instanceId = args.context?.instanceId ?? `orca-${randomUUID()}`
    const context: EphemeralVmRecipeContext = {
      ...args.context,
      instanceId,
      recipeId: this.recipe.id,
      repoPath: this.repoPath
    }
    const log = createStepLog(args.onStderr)
    const name = openShellSandboxName(instanceId)
    // One deadline across sandbox creation and checkout, as a recipe's create script gets.
    const timeoutSeconds = getEphemeralVmRecipeTimeoutSeconds(this.recipe, 'create')
    const deadline = timeoutSeconds ? AbortSignal.timeout(timeoutSeconds * 1000) : null
    const signal =
      deadline && args.signal ? AbortSignal.any([args.signal, deadline]) : (deadline ?? args.signal)
    const gateway = this.settings.gateway.trim() || this.preparedGateway
    let env = openShellEnv(gateway)
    let run = createCommandRunner(env, log, signal)
    let openshell: string | null = null
    let gatewayUsed = gateway
    let created = false
    try {
      // A sandbox made now would have no saved owner, so a crash could orphan it.
      if (this.prepareFailure) {
        throw this.prepareFailure
      }
      const cli = await resolveOpenShell(env, this.repoPath)
      openshell = cli
      if (!gatewayUsed) {
        // Record and pin the active gateway, so a later switch cannot split create from cleanup.
        gatewayUsed = await readConnectedGateway(run, cli)
        env = openShellEnv(gatewayUsed)
        run = createCommandRunner(env, log, signal)
      }
      const image = this.settings.image.trim() || DEFAULT_OPENSHELL_IMAGE
      // Idempotent per instance: a retried create reuses the sandbox it already made.
      if ((await run(cli, ['sandbox', 'get', name], { quiet: true })).code !== 0) {
        args.onSpawn?.()
        created = true
        log.line(`Creating OpenShell sandbox ${name} from ${image}`)
        const result = await withSandboxPolicy(this.settings.policyPath.trim(), (policy) =>
          run(cli, this.createArgs(name, image, policy), {
            timeoutMs: SANDBOX_CREATE_TIMEOUT_MS
          })
        )
        if (result.code !== 0) {
          throw new OpenShellStepError(
            { error: `OpenShell could not create the sandbox (exit ${result.code}).` },
            result.code
          )
        }
      }
      const result = await checkOutRepoInSandbox({
        name,
        gateway: gatewayUsed,
        openshell: cli,
        repoPath: this.repoPath,
        run,
        signal
      })
      log.line(`Sandbox ${name} is ready`)
      return {
        ok: true,
        context,
        result,
        stdout: `${JSON.stringify(result)}\n`,
        stderr: log.text()
      }
    } catch (error) {
      // Classified before cleanup, which may itself outlast the deadline.
      const failure =
        timeoutSeconds && deadline?.aborted && !args.signal?.aborted
          ? ephemeralVmTimeoutFailure('create', timeoutSeconds)
          : toStepFailure(error, args.signal)
      if (created && openshell) {
        log.line(`Create failed; deleting sandbox ${name}`)
        await runProcess({
          program: openshell,
          args: ['sandbox', 'delete', name],
          env,
          timeoutMs: QUICK_COMMAND_TIMEOUT_MS
        }).catch(() => undefined)
      }
      log.line(failure.error)
      return {
        ok: false,
        context,
        stdout: '',
        stderr: log.text(),
        exitCode: error instanceof OpenShellStepError ? error.exitCode : null,
        signal: null,
        ...failure
      }
    }
  }

  private createArgs(name: string, image: string, policy: string): string[] {
    const args = ['sandbox', 'create', '--name', name, '--from', image, '--detach', '--no-tty']
    args.push('--policy', policy)
    for (const provider of parseOpenShellProviders(this.settings.providers)) {
      args.push('--provider', provider)
    }
    return args
  }

  async runDestroy(
    args: StepArgs<EphemeralVmRecipeCleanupArgs>
  ): Promise<EphemeralVmRecipeCleanupResult> {
    const log = createStepLog(args.onStderr)
    const userData = args.recipeResult?.userData ?? args.provisionUserData ?? {}
    const name =
      readString(userData.resourceId) ??
      (args.context.instanceId ? openShellSandboxName(args.context.instanceId) : null)
    // The gateway that created the sandbox owns it, even if the setting changed since.
    const env = openShellEnv(readString(userData.gateway) ?? this.settings.gateway.trim())
    const run = createCommandRunner(env, log, args.signal)
    try {
      if (!name) {
        throw new OpenShellStepError({ error: 'The runtime record names no OpenShell sandbox.' })
      }
      const openshell = await resolveOpenShell(env, this.repoPath)
      // `delete` exits 0 for a sandbox that is already gone and non-zero when the gateway cannot be
      // reached, so only a real failure keeps the runtime retryable.
      const result = await run(openshell, ['sandbox', 'delete', name])
      if (result.code !== 0) {
        const detail = (result.stderr || result.stdout).trim()
        throw new OpenShellStepError(
          detail
            ? { error: `OpenShell could not delete sandbox ${name}: ${detail}` }
            : ephemeralVmFailure('destroyFailed'),
          result.code
        )
      }
      const alias = readString(userData.sshAlias)
      if (alias) {
        await forgetKnownHost(alias)
      }
      return { ok: true, skipped: false, stdout: '', stderr: log.text(), exitCode: 0, signal: null }
    } catch (error) {
      const failure = toStepFailure(error)
      log.line(failure.error)
      return {
        ok: false,
        skipped: false,
        stdout: '',
        stderr: log.text(),
        exitCode: error instanceof OpenShellStepError ? error.exitCode : null,
        signal: null,
        ...failure
      }
    }
  }

  // OpenShell has no pause: sleeping a workspace leaves its sandbox running.
  async runSuspend(
    _args: StepArgs<EphemeralVmRecipeLifecycleArgs>
  ): Promise<EphemeralVmRecipeCleanupResult> {
    return { ok: true, skipped: true, stdout: '', stderr: '', exitCode: null, signal: null }
  }

  async runResume(
    args: StepArgs<EphemeralVmRecipeLifecycleArgs>
  ): Promise<EphemeralVmRecipeResumeResult> {
    return { ok: true, skipped: true, context: args.context, stdout: '', stderr: '' }
  }
}

/** A user policy is passed as is; otherwise Orca's default (OpenShell's plus PTY devices) is staged. */
async function withSandboxPolicy<T>(
  policyPath: string,
  run: (policy: string) => Promise<T>
): Promise<T> {
  if (policyPath) {
    return run(policyPath)
  }
  const dir = await mkdtemp(path.join(tmpdir(), 'orca-openshell-policy-'))
  try {
    const file = path.join(dir, 'policy.yaml')
    await writeFile(file, ORCA_OPENSHELL_DEFAULT_POLICY, 'utf8')
    return await run(file)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null
}
