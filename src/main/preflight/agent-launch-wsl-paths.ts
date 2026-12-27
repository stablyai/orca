import path from 'node:path'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import {
  assertWslDistroRunningForExec,
  runAsWslLaunchUserAct
} from '../wsl/discovery/wsl-background-exec-gate'
import { resolveWslGuestPaths } from '../wsl/filesystem/wsl-guest-drive-path'
import type { InvocationHeadPlan, InvocationTokenSpec } from './agent-launch-invocation-plan'
import { StepLaunchRefusalError, refuseStepLaunch } from './agent-launch-refusal'
import { runPreflightScriptInWsl } from './preflight-wsl-command'
import {
  WSL_VERIFICATION_BEGIN,
  WSL_VERIFICATION_END,
  buildWslExecutableVerificationScript,
  mergeWslLookupEnv,
  pickWslLookupEnv,
  resolveWslRuntimeEnvFileChecks,
  type WslExecutableVerificationRequest,
  type WslScriptRuntime,
  type WslScriptToken
} from './wsl-agent-executable-identity-script'

const WSL_LAUNCH_TIMEOUT_MS = 8_000
const WSL_LAUNCH_MAX_OUTPUT_BYTES = 16_384
const MAX_WSL_PATH_LENGTH = 4_096

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code < 0x20 || code === 0x7f) {
      return true
    }
  }
  return false
}

export type WslAgentLaunchTarget = {
  distro?: string
  backgroundRead?: boolean
}

export type WslExecutablePathRecord = {
  outer: string
  inner?: string
  script?: string
}

export type WslInvocationHeadResolution = Map<number, string>

function stepRefusalOr(error: unknown, fallback: string): never {
  if (error instanceof StepLaunchRefusalError) {
    throw error
  }
  refuseStepLaunch(fallback)
}

function tokenSpec(spec: InvocationTokenSpec): WslScriptToken {
  return {
    text: spec.token,
    expandHome: spec.expandHome && spec.token.startsWith('~/')
  }
}

function runtimeSpec(script: NonNullable<InvocationHeadPlan['script']>): WslScriptRuntime {
  return {
    script: tokenSpec(script.spec),
    runtimeArgs: script.runtimeArgs.map(tokenSpec)
  }
}

function buildRequest(args: {
  agent: TuiAgent
  plan: InvocationHeadPlan
  setupEnv: Record<string, string>
  configuredEnv: Record<string, string>
}): WslExecutableVerificationRequest {
  const { agent, plan, setupEnv, configuredEnv } = args
  const outer = tokenSpec(plan.outer)
  const outerEnv = mergeWslLookupEnv(pickWslLookupEnv(setupEnv), pickWslLookupEnv(configuredEnv))
  if (plan.wrapperKind === 'direct') {
    return { kind: 'direct', agent, outer, outerEnv, preserveShellHome: true }
  }
  if (plan.wrapperKind === 'runtime' && plan.script) {
    return {
      kind: 'runtime',
      agent,
      outer,
      outerEnv,
      script: runtimeSpec(plan.script),
      preserveShellHome: true
    }
  }
  if (plan.wrapperKind === 'env' && plan.inner) {
    const innerEnv = mergeWslLookupEnv(outerEnv, pickWslLookupEnv(plan.wrapperAssignments))
    return {
      kind: 'env',
      agent,
      outer,
      outerEnv,
      inner: tokenSpec(plan.inner.spec),
      innerEnv,
      ...(plan.script ? { script: runtimeSpec(plan.script) } : {}),
      preserveShellHome: true
    }
  }
  return { kind: 'invalid' }
}

function tokenNeedsCwd(token: WslScriptToken): boolean {
  if (token.text.startsWith('/')) {
    return false
  }
  return !(token.expandHome && token.text.startsWith('~/'))
}

function executableNeedsCwd(token: WslScriptToken): boolean {
  return token.text.includes('/') && tokenNeedsCwd(token)
}

function scriptNeedsCwd(script: WslScriptRuntime): boolean {
  if (tokenNeedsCwd(script.script)) {
    return true
  }
  const checks = resolveWslRuntimeEnvFileChecks(script.runtimeArgs)
  if (!checks) {
    refuseStepLaunch('script wrapper has invalid runtime arguments')
  }
  return checks.some((check) => tokenNeedsCwd(check.path))
}

function requestNeedsCwd(request: WslExecutableVerificationRequest): boolean {
  if (request.kind === 'invalid') {
    return false
  }
  if (executableNeedsCwd(request.outer)) {
    return true
  }
  if (request.kind === 'direct') {
    return false
  }
  if (request.kind === 'env' && executableNeedsCwd(request.inner)) {
    return true
  }
  if (request.script && scriptNeedsCwd(request.script)) {
    return true
  }
  return false
}

async function resolveGuestCwd(args: {
  distro?: string
  cwd?: string
  setupDirs: readonly string[]
}): Promise<string | undefined> {
  const distro = args.distro ?? ''
  let cwd: string | undefined
  try {
    if (args.cwd) {
      const [guestCwd] = await resolveWslGuestPaths(distro, [args.cwd])
      cwd = guestCwd
    }
    if (args.setupDirs.length > 0) {
      const setupDirs = await resolveWslGuestPaths(distro, args.setupDirs)
      for (const dir of setupDirs) {
        if (path.posix.isAbsolute(dir)) {
          cwd = path.posix.normalize(dir)
        } else if (cwd) {
          cwd = path.posix.resolve(cwd, dir)
        } else {
          refuseStepLaunch('setup directory requires a launch cwd')
        }
      }
    }
  } catch (error) {
    stepRefusalOr(error, 'could not resolve the WSL launch working directory')
  }
  if (cwd !== undefined && !path.posix.isAbsolute(cwd)) {
    refuseStepLaunch('WSL launch working directory is not an absolute guest path')
  }
  return cwd
}

function validPathField(value: string, required: boolean): boolean {
  if (!required) {
    return value === ''
  }
  return (
    value.length > 0 &&
    value.length <= MAX_WSL_PATH_LENGTH &&
    !hasControlCharacter(value) &&
    value.startsWith('/')
  )
}

export function parseWslExecutablePathRecord(
  stdout: string,
  expected: { inner: boolean; script: boolean }
): WslExecutablePathRecord | null {
  const fields = stdout.split('\0')
  if (fields.length !== 5) {
    return null
  }
  const [begin, outer, inner, script, end] = fields
  if (begin !== WSL_VERIFICATION_BEGIN || end !== WSL_VERIFICATION_END) {
    return null
  }
  if (
    !validPathField(outer, true) ||
    !validPathField(inner, expected.inner) ||
    !validPathField(script, expected.script)
  ) {
    return null
  }
  return {
    outer,
    ...(expected.inner ? { inner } : {}),
    ...(expected.script ? { script } : {})
  }
}

function normalizeGuestPath(value: string): string {
  return path.posix.normalize(value)
}

function rolePathsFromRecord(
  plan: InvocationHeadPlan,
  record: WslExecutablePathRecord
): WslInvocationHeadResolution {
  const rolePaths: WslInvocationHeadResolution = new Map([[0, normalizeGuestPath(record.outer)]])
  if (plan.wrapperKind === 'env' && plan.inner && record.inner !== undefined) {
    rolePaths.set(plan.inner.relativeIndex, normalizeGuestPath(record.inner))
  }
  if (plan.script && record.script !== undefined) {
    rolePaths.set(plan.script.relativeIndex, normalizeGuestPath(record.script))
  }
  return rolePaths
}

export async function resolveWslInvocationHeadPaths(args: {
  agent: TuiAgent
  plan: InvocationHeadPlan
  setupEnv: Record<string, string>
  configuredEnv: Record<string, string>
  setupDirs: readonly string[]
  cwd?: string
  target: WslAgentLaunchTarget
}): Promise<WslInvocationHeadResolution> {
  const { plan, target } = args
  const request = buildRequest(args)
  if (request.kind === 'invalid') {
    return refuseStepLaunch('unsupported executable wrapper syntax')
  }
  return runAsWslLaunchUserAct(
    {
      isWsl: true,
      passiveRestore: target.backgroundRead === true,
      distro: target.distro ?? null
    },
    async () => {
      if (target.backgroundRead === true) {
        try {
          await assertWslDistroRunningForExec(target.distro)
        } catch (error) {
          stepRefusalOr(error, 'WSL distro is stopped for background verification')
        }
      }
      const guestCwd = await resolveGuestCwd({
        distro: target.distro,
        cwd: args.cwd,
        setupDirs: args.setupDirs
      })
      if (requestNeedsCwd(request) && !guestCwd) {
        refuseStepLaunch('WSL launch requires a guest working directory for relative paths')
      }
      const script = buildWslExecutableVerificationScript(request, { emitPaths: true })
      const result = await runPreflightScriptInWsl(
        { distro: target.distro },
        script,
        WSL_LAUNCH_TIMEOUT_MS,
        {
          ...(guestCwd ? { cwd: guestCwd } : {}),
          maxOutputBytes: WSL_LAUNCH_MAX_OUTPUT_BYTES
        }
      ).catch((error: unknown) =>
        stepRefusalOr(error, 'could not verify the Step Code executable in WSL')
      )
      if (result.timedOut) {
        refuseStepLaunch('WSL executable verification timed out')
      }
      if (result.outputTruncated) {
        refuseStepLaunch('WSL executable verification output was truncated')
      }
      if (result.code !== 0) {
        refuseStepLaunch('the WSL executable failed Step Code identity verification')
      }
      const record = parseWslExecutablePathRecord(result.stdout, {
        inner: plan.wrapperKind === 'env',
        script: plan.script !== undefined
      })
      if (!record) {
        return refuseStepLaunch('the WSL executable verification returned invalid paths')
      }
      return rolePathsFromRecord(plan, record)
    }
  )
}
