import {
  isScriptWrapperRuntime,
  normalizeCommandBasename
} from '#shared/agent-launch/catalog/agent-executable-identity'
import { collectRuntimeEnvFileArguments } from '#shared/agent-launch/catalog/agent-runtime-env-files'
import type { ConfiguredInvocationHead } from './agent-launch-command-head'
import type { InvocationHeadPlan, InvocationTokenSpec } from './agent-launch-invocation-plan'
import {
  expandHomeToken,
  resolveExecutableToken,
  resolveScriptToken
} from './agent-launch-path-resolution'
import { refuseStepLaunch } from './agent-launch-refusal'
import {
  mergeEnvAssignments,
  readExecutableFileIdentity
} from '../agent-executable/local-agent-executable-resolution'

type ExecutableRole = 'direct' | 'env' | 'runtime'

export type ResolvedHeadPaths = {
  /** Physical absolute paths used in the emitted launch command. */
  rolePaths: Map<number, string>
  verificationPath: string
  verificationWrapperPrefix: string[]
  explicitEnv: Record<string, string> | undefined
  probeEnv: NodeJS.ProcessEnv
}

function wrapperRoleOfPath(filePath: string): Exclude<ExecutableRole, 'direct'> | null {
  if (normalizeCommandBasename(filePath) === 'env') {
    return 'env'
  }
  return isScriptWrapperRuntime(filePath) ? 'runtime' : null
}

async function pinExecutableRole(args: {
  spec: InvocationTokenSpec
  env: NodeJS.ProcessEnv
  shellEnv: NodeJS.ProcessEnv
  platform: NodeJS.Platform
  cwd: string | undefined
  role: ExecutableRole
}): Promise<string> {
  const { spec, env, shellEnv, platform, cwd, role } = args
  const logicalPath = await resolveExecutableToken(
    spec.token,
    spec.raw,
    env,
    platform,
    cwd,
    shellEnv
  )
  const identity = await readExecutableFileIdentity(logicalPath)
  if (!identity) {
    refuseStepLaunch('could not resolve the executable file in the spawn environment')
  }
  const physicalPath = identity.canonicalPath
  const physicalRole = wrapperRoleOfPath(physicalPath)
  if (physicalRole !== null && physicalRole !== role) {
    refuseStepLaunch('resolved executable wrapper role is ambiguous')
  }
  return physicalPath
}

export async function resolveInvocationHeadPaths(args: {
  plan: InvocationHeadPlan
  configured: ConfiguredInvocationHead
  setupEnv: Record<string, string>
  platform: NodeJS.Platform
  spawnEnv: NodeJS.ProcessEnv
  cwd: string | undefined
}): Promise<ResolvedHeadPaths> {
  const { plan, configured, setupEnv, platform, spawnEnv, cwd } = args
  const outerEnv = mergeEnvAssignments(
    mergeEnvAssignments(spawnEnv, setupEnv, platform),
    configured.env ?? {},
    platform
  )
  const shellEnv = spawnEnv
  const outer = await pinExecutableRole({
    spec: plan.outer,
    env: outerEnv,
    shellEnv,
    platform,
    cwd,
    role: plan.wrapperKind
  })
  const rolePaths = new Map<number, string>([[0, outer]])
  const probeEnv = mergeEnvAssignments(outerEnv, plan.wrapperAssignments, platform)
  let verificationPath = outer
  let verificationWrapperPrefix: string[] = []

  if (plan.wrapperKind === 'env' && plan.inner) {
    const inner = await pinExecutableRole({
      spec: plan.inner.spec,
      env: probeEnv,
      shellEnv,
      platform,
      cwd,
      role: plan.script ? 'runtime' : 'direct'
    })
    rolePaths.set(plan.inner.relativeIndex, inner)
    verificationPath = inner
  }
  if (plan.script) {
    const { runtime, runtimeArgs } = plan.script
    const scriptPath = await resolveScriptToken(
      plan.script.spec.token,
      plan.script.spec.raw,
      shellEnv,
      platform,
      cwd,
      runtime
    )
    rolePaths.set(plan.script.relativeIndex, scriptPath)
    // A symlink can hide the runtime name on the pinned binary.
    verificationPath = runtime
    verificationWrapperPrefix = runtimeArgs.map((arg) => arg.token)
    const envFiles = collectRuntimeEnvFileArguments(verificationWrapperPrefix)
    for (const entry of envFiles ?? []) {
      const spec = runtimeArgs[entry.argIndex]
      if (!entry.inline && spec?.expandHome) {
        verificationWrapperPrefix[entry.argIndex] = expandHomeToken(
          spec.token,
          spec.raw,
          shellEnv,
          platform
        )
      }
    }
    verificationWrapperPrefix.push(scriptPath)
  }

  return {
    rolePaths,
    verificationPath,
    verificationWrapperPrefix,
    explicitEnv: plan.explicitEnv,
    probeEnv
  }
}
