import {
  agentSessionFailureFact,
  providerDiagnostic
} from '#shared/agent-session/failures/agent-session-failure'
import { isCodexProviderModelId } from '#shared/agent-session/options/model-catalog/codex-provider-model'
import { compareAppVersions, isValidAppVersion } from '#shared/app-lifecycle/identity/app-version'
import { knownModelRequirements } from '../../../agent-cli-update/agent-cli-model-requirements'
import { StructuredAgentSessionInputNotAdmitted } from '../../../native-chat/agent-session-wire/delivery/structured-agent-session-input-admission'
import { codexThreadModel } from '../launch/codex-thread-model-selection'
import type { CodexTurnHost } from './codex-structured-turn-contract'
import { codexDispatchRejection } from './codex-structured-turn-end-settlement'

type CodexModelCliRequirement = {
  name: string
  minVersion: string
  runningVersion: string
}

type CodexModelCliRequirementHost = Pick<
  CodexTurnHost,
  | 'modelProvider'
  | 'modelProviderDefaultEndpoint'
  | 'usesLocalModelCatalog'
  | 'selectedModelProvider'
  | 'launchedCli'
>

/** The minimum Codex CLI a built-in OpenAI model needs when the running CLI is older. */
export function codexModelCliRequirement(
  host: CodexModelCliRequirementHost,
  model: string | undefined
): CodexModelCliRequirement | null {
  if (
    !model ||
    host.selectedModelProvider ||
    isCodexProviderModelId(model) ||
    host.modelProvider !== 'openai' ||
    host.modelProviderDefaultEndpoint !== true ||
    host.usesLocalModelCatalog === true
  ) {
    return null
  }
  const runningVersion = host.launchedCli?.runningVersion
  if (!runningVersion || !isValidAppVersion(runningVersion)) {
    return null
  }
  const requirement = knownModelRequirements().models.find(
    (entry) => entry.agent === 'codex' && entry.id === model && entry.runsFrom
  )
  if (!requirement?.runsFrom || compareAppVersions(runningVersion, requirement.runsFrom) >= 0) {
    return null
  }
  return {
    name: requirement.name,
    minVersion: requirement.runsFrom,
    runningVersion
  }
}

/** Reject a fresh turn before `turn/start` when the running Codex CLI lacks model metadata. */
export function assertCodexCliSupportsModel(
  host: CodexModelCliRequirementHost,
  model: string | undefined
): void {
  const requirement = codexModelCliRequirement(host, model)
  if (!requirement) {
    return
  }
  const cliTooOld =
    host.launchedCli?.owner === 'own'
      ? {
          model: requirement.name,
          agent: 'codex' as const,
          minVersion: requirement.minVersion,
          cliVersion: requirement.runningVersion
        }
      : { model: requirement.name }
  throw new StructuredAgentSessionInputNotAdmitted({
    state: 'rejected',
    returnCard: true,
    ...codexDispatchRejection(
      agentSessionFailureFact('modelUnavailable', {
        neverReachedAgent: true,
        cliTooOld
      })
    )
  })
}

/** The model a turn sends to its thread; a selection for another provider never reaches Codex. */
export function codexTurnModel(host: CodexTurnHost, id: string | undefined): string | undefined {
  if (id === undefined) {
    return undefined
  }
  try {
    return codexThreadModel(id, host.selectedModelProvider)
  } catch (error) {
    throw new StructuredAgentSessionInputNotAdmitted({
      state: 'rejected',
      ...codexDispatchRejection(
        agentSessionFailureFact('providerRejected', {
          detail: providerDiagnostic(
            error instanceof Error ? error.message : 'Invalid configured Codex model selection',
            'log'
          ),
          neverReachedAgent: true
        })
      )
    })
  }
}
