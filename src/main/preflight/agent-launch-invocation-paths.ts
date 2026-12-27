import {
  isScriptWrapperRuntime,
  normalizeCommandBasename
} from '#shared/agent-launch/catalog/agent-executable-identity'
import { collectRuntimeEnvFileArguments } from '#shared/agent-launch/catalog/agent-runtime-env-files'
import type { ConfiguredInvocationHead, LocatedInvocationHead } from './agent-launch-command-head'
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
  /** Physical targets or role-preserving paths for read-only identity verification. */
  verificationPaths: Map<number, string>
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
}): Promise<{ physicalPath: string; verificationPath: string }> {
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
  if (role === 'direct' || physicalRole === role) {
    return { physicalPath, verificationPath: physicalPath }
  }
  if (wrapperRoleOfPath(logicalPath) !== role) {
    refuseStepLaunch('resolved executable wrapper role is ambiguous')
  }
  return { physicalPath, verificationPath: logicalPath }
}

export async function resolveInvocationHeadPaths(args: {
  plan: InvocationHeadPlan
  located: LocatedInvocationHead
  configured: ConfiguredInvocationHead
  setupEnv: Record<string, string>
  platform: NodeJS.Platform
  spawnEnv: NodeJS.ProcessEnv
  cwd: string | undefined
}): Promise<ResolvedHeadPaths> {
  const { plan, located, configured, setupEnv, platform, spawnEnv, cwd } = args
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
  const rolePaths = new Map<number, string>([[0, outer.physicalPath]])
  const verificationPaths = new Map<number, string>([[0, outer.verificationPath]])
  let innerEnv = outerEnv

  if (plan.wrapperKind === 'env' && plan.inner) {
    innerEnv = mergeEnvAssignments(outerEnv, plan.wrapperAssignments, platform)
    const inner = await pinExecutableRole({
      spec: plan.inner.spec,
      env: innerEnv,
      shellEnv,
      platform,
      cwd,
      role: plan.script ? 'runtime' : 'direct'
    })
    rolePaths.set(plan.inner.relativeIndex, inner.physicalPath)
    verificationPaths.set(plan.inner.relativeIndex, inner.verificationPath)
  }
  const runtimeEnvFileHomeExpansions = new Map<number, string>()
  if (plan.script) {
    const runtimeCommand = plan.inner?.spec.token ?? plan.outer.token
    const scriptPath = await resolveScriptToken(
      plan.script.spec.token,
      plan.script.spec.raw,
      shellEnv,
      platform,
      cwd,
      runtimeCommand
    )
    rolePaths.set(plan.script.relativeIndex, scriptPath)
    verificationPaths.set(plan.script.relativeIndex, scriptPath)

    const runtimeArgs = plan.script.runtimeArgs
    const envFileArgs = collectRuntimeEnvFileArguments(runtimeArgs.map((arg) => arg.token))
    if (envFileArgs) {
      const runtimeArgsStart = plan.script.relativeIndex - runtimeArgs.length
      for (const entry of envFileArgs) {
        if (entry.inline) {
          continue
        }
        const spec = runtimeArgs[entry.argIndex]
        if (!spec?.expandHome) {
          continue
        }
        runtimeEnvFileHomeExpansions.set(
          runtimeArgsStart + entry.argIndex,
          expandHomeToken(spec.token, spec.raw, shellEnv, platform)
        )
      }
    }
  }

  const probeEnv = mergeEnvAssignments(outerEnv, plan.wrapperAssignments, platform)
  const verificationWrapperPrefix =
    located.wrapperPrefix === null
      ? []
      : plan.headTokens.slice(1).map((token, index) => {
          const relativeIndex = 1 + index
          return (
            verificationPaths.get(relativeIndex) ??
            runtimeEnvFileHomeExpansions.get(relativeIndex) ??
            token
          )
        })

  return {
    rolePaths,
    verificationPaths,
    verificationWrapperPrefix,
    explicitEnv: plan.explicitEnv,
    probeEnv
  }
}
