// A stored policy revision sent back as the next one with one part changed. Requests are strict,
// so only the editable fields are copied; server-fixed parts (prefixes, results) stay the server's.
import type {
  PolicyInput,
  PolicyView,
  PublishPolicyInput
} from '../../../../shared/cloud-bots/cloud-bots-policy-wire'
import { cloudBotLoginAgent } from './cloud-bot-login-provider'

export function policyInputFrom(view: PolicyView, publish: PublishPolicyInput): PolicyInput {
  const { repo, environment, budgets, payer } = view
  return {
    instructions: view.instructions,
    repo: {
      githubRepoId: repo.githubRepoId,
      fullName: repo.fullName,
      installationId: repo.installationId,
      baseBranch: repo.baseBranch
    },
    environment: {
      environmentId: environment.environmentId,
      buildId: environment.buildId,
      machineSize: environment.machineSize === 'large' ? 'large' : 'standard'
    },
    // The bot's own harness: a Codex bot's settings save must not turn it into a Claude Code one.
    harness: {
      agent: cloudBotLoginAgent(view.harness.agent),
      model: view.harness.model,
      ...(view.harness.effort === 'low' ||
      view.harness.effort === 'medium' ||
      view.harness.effort === 'high'
        ? { effort: view.harness.effort }
        : {})
    },
    payer:
      payer.kind === 'bot_secret' && payer.secretName
        ? { kind: 'bot_secret', secretName: payer.secretName }
        : { kind: 'agent_login', agent: cloudBotLoginAgent(payer.agent) },
    egress: { preset: 'bot-default', extraHosts: view.egress.extraHosts },
    budgets: {
      runMaxComputeMin: budgets.runMaxComputeMin,
      maxConcurrentWorkers: budgets.maxConcurrentWorkers,
      maxTasksPerRun: budgets.maxTasksPerRun,
      ...(budgets.runMaxModelUsd !== undefined ? { runMaxModelUsd: budgets.runMaxModelUsd } : {}),
      ...(budgets.botDailyModelUsd !== undefined
        ? { botDailyModelUsd: budgets.botDailyModelUsd }
        : {})
    },
    publish,
    ...(view.checkCommand ? { checkCommand: view.checkCommand } : {})
  }
}
