import type { PtySpawnOutcome } from '../../ipc/pty/spawn/spawn-outcome'
import { agentHookServer } from '../../agent-hooks/server/agent-hook-server'
import type { TerminalRecordsPart } from '../../runtime/terminal/records/terminal-records-part'
import type { TerminalInputPart } from '../../runtime/terminal/input/terminal-input-part'
import type { PtyHostPart } from '../../runtime/terminal/lifecycle/pty-host-part'
import type { IPtyProvider } from '../../providers/pty/provider-contract'
import type { PtySpawnResult } from '../../providers/pty/spawn-result'
import { ptyIncarnationById, ptyOwnership } from '../../providers/pty/ownership-state'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { isPtyIncarnationId } from '#shared/terminal/pty/lifecycle/pty-incarnation'
import {
  OPENCODE_STARTUP_PROMPT_NONCE_ENV,
  OPENCODE_STARTUP_PROMPT_SHA256_ENV
} from '#shared/agent-launch/startup/opencode-startup-prompt'
import { OpenCodeStartupPromptClaims } from './opencode-startup-prompt-claims'

type OpenCodePromptRuntime = {
  parts: {
    records: Pick<TerminalRecordsPart, 'terminalRunFacts'>
    input: Pick<TerminalInputPart, 'readOpenCodeStartupPromptOwner'>
    ptyHost: Pick<PtyHostPart, 'isPtyStopRequested' | 'subscribeToPtyExit'>
  }
}
const claims = new OpenCodeStartupPromptClaims()

export function reserveOpenCodeStartupPrompt(nonce: string, digest: string): boolean {
  agentHookServer.setStartupPromptClaimListener(
    (body) => claims.claim(body),
    () => claims.clear()
  )
  return claims.register(nonce, digest, () => 'pending')
}

export async function commitPtyWithOpenCodePromptIntent<
  Result extends PtySpawnResult | PtySpawnOutcome
>(
  context: {
    env?: Record<string, string>
    spawnEnv?: Record<string, string>
    deps: { runtime?: OpenCodePromptRuntime }
    result: PtySpawnResult
    provider: Pick<IPtyProvider, 'hasPty'>
    args: { connectionId?: string | null }
  },
  commit: () => Promise<Result>
): Promise<Result> {
  const options = {
    env: context.spawnEnv ?? context.env,
    runtime: context.deps.runtime,
    result: context.result,
    provider: context.provider,
    connectionId: context.args.connectionId
  }
  const facts = options.runtime?.parts.records.terminalRunFacts
  facts?.reserveSpawnCommit(options.result)
  try {
    const result = await commit()
    const accepted = acceptedPromptSpawnResult(result)
    if (accepted) {
      bindOpenCodeStartupPromptOwner({ ...options, result: accepted })
    } else {
      const nonce = options.env?.[OPENCODE_STARTUP_PROMPT_NONCE_ENV]
      if (nonce) {
        claims.cancel(nonce)
      }
    }
    return result
  } catch (error) {
    const nonce = options.env?.[OPENCODE_STARTUP_PROMPT_NONCE_ENV]
    if (nonce) {
      claims.cancel(nonce)
    }
    throw error
  } finally {
    facts?.discardSpawnCommit(options.result)
  }
}

function acceptedPromptSpawnResult(
  result: PtySpawnResult | PtySpawnOutcome
): PtySpawnResult | null {
  return 'kind' in result ? (result.kind === 'registration-exited' ? null : result.result) : result
}

export function bindOpenCodeStartupPromptOwner(options: {
  env: Record<string, string> | undefined
  result: PtySpawnResult
  runtime: OpenCodePromptRuntime | undefined
  provider: Pick<IPtyProvider, 'hasPty'>
  connectionId?: string | null
}): void {
  const { env, result, runtime, provider } = options
  const nonce = env?.[OPENCODE_STARTUP_PROMPT_NONCE_ENV]
  const digest = env?.[OPENCODE_STARTUP_PROMPT_SHA256_ENV]
  const launchToken = env?.ORCA_AGENT_LAUNCH_TOKEN
  const incarnation = result.incarnationId
  if (
    options.connectionId ||
    !runtime ||
    result.isReattach ||
    result.agentSessionEnsure?.disposition === 'adopted' ||
    !isPtyIncarnationId(incarnation) ||
    !nonce ||
    !digest ||
    !launchToken
  ) {
    if (nonce) {
      claims.cancel(nonce)
    }
    return
  }
  let unsubscribe = () => {}
  if (
    claims.admit(
      nonce,
      () => {
        if (
          ptyOwnership.get(result.id) !== LOCAL_EXECUTION_HOST_ID ||
          ptyIncarnationById.get(result.id) !== incarnation ||
          provider.hasPty?.(result.id) !== true ||
          runtime.parts.ptyHost.isPtyStopRequested(result.id)
        ) {
          return null
        }
        return runtime.parts.input.readOpenCodeStartupPromptOwner(
          result.id,
          incarnation,
          launchToken
        )
      },
      () => unsubscribe()
    )
  ) {
    unsubscribe = runtime.parts.ptyHost.subscribeToPtyExit(result.id, () => claims.cancel(nonce))
  }
}
