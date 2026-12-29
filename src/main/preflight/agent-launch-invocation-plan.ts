import {
  isScriptWrapperRuntime,
  isShellBinary,
  normalizeCommandBasename
} from '#shared/agent-launch/catalog/agent-executable-identity'
import type {
  ConfiguredInvocationHead,
  LocatedInvocationHead,
  ParsedInvocation
} from './agent-launch-command-head'
import { refuseStepLaunch } from './agent-launch-refusal'

const ENV_ASSIGNMENT_RE = /^[A-Za-z_][A-Za-z0-9_]*=/

export type InvocationTokenSpec = {
  token: string
  raw: string
  expandHome: boolean
}

export type InvocationHeadPlan = {
  outer: InvocationTokenSpec
  wrapperKind: 'direct' | 'env' | 'runtime'
  wrapperAssignments: Record<string, string>
  inner?: { relativeIndex: number; spec: InvocationTokenSpec }
  script?: {
    runtime: string
    relativeIndex: number
    spec: InvocationTokenSpec
    runtimeArgs: readonly InvocationTokenSpec[]
  }
  headTokens: readonly string[]
  explicitEnv: Record<string, string> | undefined
}

export function tokenSpecAt(
  invocation: ParsedInvocation,
  tokenIndex: number,
  platform: NodeJS.Platform
): InvocationTokenSpec {
  const token = invocation.tokens[tokenIndex]
  const span = invocation.spans[tokenIndex]
  const raw = invocation.inner.slice(span.start, span.end)
  const tokenTilde = token.startsWith('~/') || (platform === 'win32' && token.startsWith('~\\'))
  const rawTilde = raw.startsWith('~/') || (platform === 'win32' && raw.startsWith('~\\'))
  return { token, raw, expandHome: tokenTilde && rawTilde }
}

function parseWrapperAssignments(tokens: readonly string[], count: number): Record<string, string> {
  const assignments: Record<string, string> = {}
  for (let index = 0; index < count; index += 1) {
    const token = tokens[index]
    const eqIndex = token.indexOf('=')
    assignments[token.slice(0, eqIndex)] = token.slice(eqIndex + 1)
  }
  return assignments
}

function runtimeArgSpecs(
  invocation: ParsedInvocation,
  programIndex: number,
  start: number,
  end: number,
  platform: NodeJS.Platform
): InvocationTokenSpec[] {
  const specs: InvocationTokenSpec[] = []
  for (let index = start; index < end; index += 1) {
    specs.push(tokenSpecAt(invocation, programIndex + index, platform))
  }
  return specs
}

export function buildInvocationHeadPlan(args: {
  located: LocatedInvocationHead
  configured: ConfiguredInvocationHead
  setupEnv: Record<string, string>
  platform: NodeJS.Platform
}): InvocationHeadPlan {
  const { located, configured, setupEnv, platform } = args
  const { invocation, wrapperPrefix, headTokenCount } = located
  const { tokens, programIndex } = invocation
  const headTokens = tokens.slice(programIndex, programIndex + headTokenCount)
  const outer = tokenSpecAt(invocation, programIndex, platform)
  const outerBase = normalizeCommandBasename(outer.token)
  const explicitEnvFor = (
    wrapperAssignments: Record<string, string>
  ): Record<string, string> | undefined => {
    const explicitAssignments = { ...setupEnv, ...configured.env, ...wrapperAssignments }
    return Object.keys(explicitAssignments).length > 0 ? explicitAssignments : undefined
  }

  if (wrapperPrefix === null) {
    if (outerBase === 'env' || isScriptWrapperRuntime(outer.token) || isShellBinary(outer.token)) {
      refuseStepLaunch('unsupported wrapper syntax')
    }
    return {
      outer,
      wrapperKind: 'direct',
      wrapperAssignments: {},
      headTokens,
      explicitEnv: explicitEnvFor({})
    }
  }

  if (outerBase === 'env') {
    let assignmentCount = 0
    while (
      assignmentCount < headTokens.length - 1 &&
      ENV_ASSIGNMENT_RE.test(headTokens[1 + assignmentCount])
    ) {
      assignmentCount += 1
    }
    const innerRelativeIndex = 1 + assignmentCount
    if (innerRelativeIndex >= headTokens.length) {
      refuseStepLaunch('env wrapper has no executable')
    }
    const wrapperAssignments = parseWrapperAssignments(headTokens.slice(1), assignmentCount)
    const inner = {
      relativeIndex: innerRelativeIndex,
      spec: tokenSpecAt(invocation, programIndex + innerRelativeIndex, platform)
    }
    if (configured.scriptRuntime || isScriptWrapperRuntime(inner.spec.token)) {
      const scriptRelativeIndex = wrapperPrefix.length
      if (scriptRelativeIndex <= innerRelativeIndex || scriptRelativeIndex >= headTokens.length) {
        refuseStepLaunch('script wrapper has no script target')
      }
      const scriptSpec = tokenSpecAt(invocation, programIndex + scriptRelativeIndex, platform)
      return {
        outer,
        wrapperKind: 'env',
        wrapperAssignments,
        inner,
        script: {
          runtime: configured.scriptRuntime ?? normalizeCommandBasename(inner.spec.token),
          relativeIndex: scriptRelativeIndex,
          spec: scriptSpec,
          runtimeArgs: runtimeArgSpecs(
            invocation,
            programIndex,
            innerRelativeIndex + 1,
            scriptRelativeIndex,
            platform
          )
        },
        headTokens,
        explicitEnv: explicitEnvFor(wrapperAssignments)
      }
    }
    return {
      outer,
      wrapperKind: 'env',
      wrapperAssignments,
      inner,
      headTokens,
      explicitEnv: explicitEnvFor(wrapperAssignments)
    }
  }

  if (configured.scriptRuntime || isScriptWrapperRuntime(outer.token)) {
    const scriptRelativeIndex = wrapperPrefix.length
    if (scriptRelativeIndex <= 0 || scriptRelativeIndex >= headTokens.length) {
      refuseStepLaunch('script wrapper has no script target')
    }
    const scriptSpec = tokenSpecAt(invocation, programIndex + scriptRelativeIndex, platform)
    return {
      outer,
      wrapperKind: 'runtime',
      wrapperAssignments: {},
      script: {
        runtime: configured.scriptRuntime ?? outerBase,
        relativeIndex: scriptRelativeIndex,
        spec: scriptSpec,
        runtimeArgs: runtimeArgSpecs(invocation, programIndex, 1, scriptRelativeIndex, platform)
      },
      headTokens,
      explicitEnv: explicitEnvFor({})
    }
  }

  refuseStepLaunch('unsupported executable wrapper syntax')
}
