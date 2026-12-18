import {
  DOUBAO_SHARED_SERVICE_RECOVERY,
  isDoubaoSharedServiceFailure
} from '../../../shared/agent-launch/startup/doubao-shared-service-failure'
import { readDoubaoModelList } from '../../../shared/agent-session/options/model-catalog/doubao-model-list-probe'
import { buildClaudeModelListArgs } from '../../../shared/agent-session/options/model-catalog/claude-model-list-probe'
import type { CommitMessageModel } from '../../../shared/source-control/ai/generation/commit-message-agent-spec'
import { CODEX_SHORT_LIVED_PROBE_APP_SERVER_ARGS } from '../../codex-cli/codex-read-only-app-server-args'
import type { CommandTemplateBackslash } from '../../../shared/source-control/ai/generation/commit-message-prompt'
import type { CommitMessagePlan } from '../../../shared/source-control/ai/generation/commit-message-plan'
import { planAgentBinary } from '../../../shared/agent-launch/startup/agent-command-plan'
import { withStartupUpdatePromptSuppressionEnv } from '../../../shared/agent-launch/startup/agent-startup-update-prompt'
import type { AgentModelProbeSpec } from '../../../shared/agent-session/options/model-catalog/agent-model-probe-spec'
import { withoutLeadingTerminalEscapes } from '../../../shared/json-stream/terminal-escape-prefix'
import { formatAgentCliFailureMessage } from '../failures/source-control-agent-failure'
import type { DiscoverCommitMessageModelsResult } from '../source-control-text-generation-types'

export function staticModelDiscoveryResult(
  spec: AgentModelProbeSpec,
  models = spec.models,
  defaultModelId = spec.defaultModelId,
  catalogOrigin: 'probe' | 'spec' = 'spec'
): Extract<DiscoverCommitMessageModelsResult, { success: true }> {
  return {
    success: true,
    capability: {
      id: spec.id,
      label: spec.label,
      modelSource: spec.modelSource,
      defaultModelId,
      models
    },
    models,
    defaultModelId,
    catalogOrigin
  }
}

export function finalizeModelDiscoveryOutput(
  spec: AgentModelProbeSpec,
  stdout: string,
  stderr: string,
  code: number | null
): DiscoverCommitMessageModelsResult {
  if (code !== 0) {
    console.error('[commit-message] Model discovery failed:', {
      label: spec.label,
      exitCode: code,
      stdout,
      stderr
    })
    return {
      success: false,
      error:
        spec.id === 'doubao' && isDoubaoSharedServiceFailure(`${stderr}\n${stdout}`)
          ? DOUBAO_SHARED_SERVICE_RECOVERY
          : formatAgentCliFailureMessage(spec.label, stdout, stderr, code)
    }
  }
  if (spec.id === 'doubao') {
    const listed = readDoubaoModelList(stdout) ?? readDoubaoModelList(stderr)
    if (!listed) {
      return { success: false, error: 'Could not read the Doubao model list.' }
    }
    return listed.length
      ? discoveredModelsResult(spec, listed)
      : staticModelDiscoveryResult(spec, [], spec.defaultModelId, 'probe')
  }
  const parse =
    spec.modelDiscovery && 'parse' in spec.modelDiscovery ? spec.modelDiscovery.parse : null
  // A Command that colors or titles the tab first glues those escapes to the listing's first line.
  let models = parse?.(withoutLeadingTerminalEscapes(stdout)) ?? []
  if (models.length === 0 && stderr.trim()) {
    models = parse?.(withoutLeadingTerminalEscapes(stderr)) ?? []
  }
  return discoveredModelsResult(spec, models)
}

/** Wraps a probe's models, falling back to the spec's list when it found none. */
export function discoveredModelsResult(
  spec: AgentModelProbeSpec,
  discovered: CommitMessageModel[]
): DiscoverCommitMessageModelsResult {
  let models = discovered
  if (models.length === 0) {
    if (spec.models.length > 0) {
      console.warn('[commit-message] Model discovery returned no models; using static fallback:', {
        label: spec.label
      })
      return staticModelDiscoveryResult(spec)
    }
    return { success: false, error: `${spec.label} returned no available models.` }
  }
  if (spec.id === 'opencode' || spec.id === 'opencode2') {
    const configuredDefault = spec.models.find((model) => model.id === 'default')
    if (configuredDefault && !models.some((model) => model.id === 'default')) {
      models = [configuredDefault, ...models]
    }
  }
  // Static default sentinels preserve the CLI's configured provider despite concrete discovered models.
  const defaultModelId =
    spec.defaultModelId === 'default' || models.some((model) => model.id === spec.defaultModelId)
      ? spec.defaultModelId
      : (models.find((model) => model.isDefault)?.id ?? models[0].id)
  return staticModelDiscoveryResult(spec, models, defaultModelId, 'probe')
}

export function planModelDiscovery(
  spec: AgentModelProbeSpec,
  agentCommandOverride?: string,
  backslash: CommandTemplateBackslash = 'escape',
  strictMcp = true
): { ok: true; plan: CommitMessagePlan } | { ok: false; error: string } {
  const modelDiscovery = spec.modelDiscovery
  if (!modelDiscovery) {
    return { ok: false, error: `${spec.label} does not support dynamic model discovery.` }
  }
  const command = planAgentBinary(modelDiscovery.binary, agentCommandOverride, backslash)
  if (!command.ok) {
    return command
  }
  const args =
    'listing' in modelDiscovery
      ? CODEX_SHORT_LIVED_PROBE_APP_SERVER_ARGS
      : spec.id === 'claude'
        ? buildClaudeModelListArgs(strictMcp, command.prefixArgs)
        : modelDiscovery.args
  const env = withStartupUpdatePromptSuppressionEnv(spec.id, command.env)
  return {
    ok: true,
    plan: {
      binary: command.binary,
      args: [...command.prefixArgs, ...args],
      stdinPayload: 'stdinPayload' in modelDiscovery ? (modelDiscovery.stdinPayload ?? null) : null,
      label: spec.label,
      ...(env ? { env } : {})
    }
  }
}
