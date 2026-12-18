import { prefixRpcMethodGroup, type LazyRpcMethodGroup } from '../lazy-rpc-method-group'
import { loadBotSubsystems } from '../../construction/bot-subsystems-slot'
import { loadOrchestrationDbClass } from '../../orchestration/db/orchestration-db-class'

// The sidebar reads these inventories before any bot, connector or webhook is used.
const inventory = prefixRpcMethodGroup(
  ['bots.groups.', 'bots.access.'],
  async () => {
    const [bots, groups, access, sessions] = await Promise.all([
      import('./bots-list'),
      import('./bot-groups'),
      import('./bots-access'),
      import('./mcp-stale-sessions')
    ])
    return [
      bots.BOT_LIST_METHOD,
      ...groups.BOT_GROUP_METHODS,
      ...access.BOT_ACCESS_METHODS,
      sessions.MCP_STALE_SESSIONS_METHOD
    ]
  },
  { exactNames: ['bots.list', 'mcpServers.sessions.stale'] }
)

export const LAZY_INTEGRATION_RPC_METHOD_GROUPS: readonly LazyRpcMethodGroup[] = [
  inventory,
  prefixRpcMethodGroup(
    ['bots.', 'botShare.', 'sharedBots.', 'mcpServers.', 'webhooks.'],
    async () => {
      // Bot writes may create the orchestration DB synchronously; connector hosts install with bot subsystems.
      const [{ BOT_RPC_METHODS }] = await Promise.all([
        import('./bot-rpc-methods'),
        loadBotSubsystems(),
        loadOrchestrationDbClass()
      ])
      return BOT_RPC_METHODS.filter((method) => !inventory.matches(method.name))
    },
    { exactNames: ['worktree.releaseBotHome'] }
  ),
  prefixRpcMethodGroup(['connector.'], async () => {
    const [{ CONNECTOR_METHODS }, { CONNECTOR_SLACK_MIRROR_METHODS }] = await Promise.all([
      import('./connectors/connector'),
      import('./connectors/connector-slack-mirror'),
      loadBotSubsystems(),
      loadOrchestrationDbClass()
    ])
    return [...CONNECTOR_METHODS, ...CONNECTOR_SLACK_MIRROR_METHODS]
  }),
  prefixRpcMethodGroup(['google.'], async () => {
    const [
      { GOOGLE_METHODS },
      { GOOGLE_READ_METHODS },
      { GOOGLE_FILES_METHODS },
      { GOOGLE_WRITE_METHODS }
    ] = await Promise.all([
      import('./google'),
      import('./google-read'),
      import('./google-files'),
      import('./google-write')
    ])
    return [
      ...GOOGLE_METHODS,
      ...GOOGLE_READ_METHODS,
      ...GOOGLE_FILES_METHODS,
      ...GOOGLE_WRITE_METHODS
    ]
  }),
  prefixRpcMethodGroup(
    ['emulator.'],
    async () => (await import('./emulator/emulator')).EMULATOR_METHODS
  ),
  prefixRpcMethodGroup(['speech.'], async () => (await import('./speech/speech')).SPEECH_METHODS),
  prefixRpcMethodGroup(
    ['gitlab.'],
    async () => (await import('./source-control/gitlab/gitlab')).GITLAB_METHODS
  ),
  prefixRpcMethodGroup(
    ['bitbucket.'],
    async () => (await import('./source-control/bitbucket/bitbucket')).BITBUCKET_METHODS
  ),
  prefixRpcMethodGroup(
    ['hostedReview.'],
    async () => (await import('./source-control/reviews/hosted-review')).HOSTED_REVIEW_METHODS
  ),
  prefixRpcMethodGroup(['linear.'], async () => {
    const [{ LINEAR_METHODS }, { LINEAR_AGENT_ACCESS_METHODS }] = await Promise.all([
      import('./integrations/linear/linear'),
      import('./integrations/linear/linear-agent-access')
    ])
    return [...LINEAR_METHODS, ...LINEAR_AGENT_ACCESS_METHODS]
  }),
  prefixRpcMethodGroup(
    ['jira.'],
    async () => (await import('./integrations/jira/jira')).JIRA_METHODS,
    { streamingNames: ['jira.attachmentImage', 'jira.getIssueStream', 'jira.issueCommentsStream'] }
  ),
  prefixRpcMethodGroup(['harness.'], async () => {
    const [{ HARNESS_METHODS }, { HARNESS_FLOW_METHODS }, { HARNESS_RUN_METHODS }] =
      await Promise.all([
        import('./harness/harness'),
        import('./harness/harness-flows'),
        import('./harness/harness-runs')
      ])
    return [...HARNESS_METHODS, ...HARNESS_FLOW_METHODS, ...HARNESS_RUN_METHODS]
  }),
  prefixRpcMethodGroup(['brain.'], async () => (await import('./brain/brain')).BRAIN_METHODS),
  prefixRpcMethodGroup(
    ['cloudAccounts.'],
    async () => (await import('./cloud-accounts/cloud-accounts')).CLOUD_ACCOUNT_METHODS
  ),
  prefixRpcMethodGroup(
    ['computer.'],
    async () => (await import('./computer/computer')).COMPUTER_METHODS
  ),
  prefixRpcMethodGroup(['automation.', 'runtime.automaticWork.'], async () => {
    const [{ AUTOMATION_METHODS }, { AUTOMATIC_WORK_METHODS }, { AUTOMATION_QUEUE_METHODS }] =
      await Promise.all([
        import('./automations/automations'),
        import('./automations/automatic-work'),
        import('./automations/automation-queue')
      ])
    return [...AUTOMATION_METHODS, ...AUTOMATIC_WORK_METHODS, ...AUTOMATION_QUEUE_METHODS]
  }),
  prefixRpcMethodGroup(['artifacts.'], async () => {
    const [{ ARTIFACT_METHODS }, { CLAUDE_ARTIFACT_METHODS }] = await Promise.all([
      import('./artifacts/artifacts'),
      import('./artifacts/claude-artifacts')
    ])
    return [...ARTIFACT_METHODS, ...CLAUDE_ARTIFACT_METHODS]
  }),
  prefixRpcMethodGroup(['skills.'], async () => (await import('./skills/skills')).SKILL_METHODS),
  prefixRpcMethodGroup(
    ['linkPreview.'],
    async () => (await import('./link-preview/link-preview')).LINK_PREVIEW_METHODS
  ),
  prefixRpcMethodGroup(
    ['diagnostics.'],
    async () => (await import('./host-management/diagnostics')).DIAGNOSTICS_METHODS
  ),
  prefixRpcMethodGroup(
    ['managedServer.'],
    async () => (await import('./host-management/managed-server')).MANAGED_SERVER_METHODS
  )
]
