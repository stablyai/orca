// When a local chat runs `orca automations create|edit --environment <remote>`, the remote host
// cannot write into the local chat's transcript. Record the saved-automation card locally with
// the remote host's identity so Copy URL and live status route to that paired server.
import type { AgentJournalAutomationSavedHost } from '../../shared/agent-journal-orca-card-items'
import { readInjectedAgentSessionId } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import type { Automation } from '../../shared/automations/automation-definition'
import {
  botAutomationFacts,
  type BotAutomationFactsSource
} from '../../shared/bots/bot-automation-rows'
import type { HandlerContext } from '../dispatch/dispatch'
import { RuntimeClient } from '../runtime/client'
import { resolveEnvironment } from '../runtime/pairing/environments'

type RemoteCardClient = Pick<
  HandlerContext['client'],
  'isRemote' | 'userDataPath' | 'environmentSelector'
> & {
  call: (
    method: 'status.get'
  ) => Promise<{ result: { hostDescriptor?: { installationId?: string } } }>
}

type ResolveSavedEnvironment = (
  userDataPath: string,
  selector: string
) => Promise<{ id: string; name: string }>

type RemoteSavedCardDeps = {
  readCallerSessionId?: () => string | undefined
  resolveSavedEnvironment?: ResolveSavedEnvironment
  createLocalClient?: (userDataPath: string) => {
    call: (method: 'automation.recordSavedCard', params: unknown) => Promise<unknown>
  }
}

const DEFAULT_LOCAL_CARD_TIMEOUT_MS = 5000

async function resolveRemoteHostMetadata(
  client: RemoteCardClient,
  botName: string | undefined,
  resolveSavedEnvironment: ResolveSavedEnvironment
): Promise<AgentJournalAutomationSavedHost> {
  const selector = client.environmentSelector?.trim() || undefined
  const env = selector
    ? await resolveSavedEnvironment(client.userDataPath, selector).catch(() => null)
    : null
  const status = await client
    .call('status.get')
    .then((response) => response.result)
    .catch(() => null)
  const installationId = status?.hostDescriptor?.installationId?.trim() || undefined
  const environmentId = env?.id ?? selector
  const label = env?.name ?? selector
  return {
    ...(environmentId ? { environmentId } : {}),
    ...(installationId ? { installationId } : {}),
    ...(label ? { label } : {}),
    ...(botName ? { botName } : {})
  }
}

/** Records a remote save's automation card in the local caller chat; never fails the CLI command. */
export async function recordRemoteAutomationSavedCard(
  client: RemoteCardClient,
  change: 'created' | 'updated',
  automation: BotAutomationFactsSource & Pick<Automation, 'bot'>,
  options?: { botName?: string },
  deps?: RemoteSavedCardDeps
): Promise<void> {
  if (!client.isRemote) {
    return
  }
  const callerSessionId = (deps?.readCallerSessionId ?? readInjectedAgentSessionId)()
  if (!callerSessionId) {
    return
  }
  try {
    const host = await resolveRemoteHostMetadata(
      client,
      options?.botName,
      deps?.resolveSavedEnvironment ?? resolveEnvironment
    )
    const localClient = (
      deps?.createLocalClient ??
      ((userDataPath) => new RuntimeClient(userDataPath, DEFAULT_LOCAL_CARD_TIMEOUT_MS, null, null))
    )(client.userDataPath)
    await localClient.call('automation.recordSavedCard', {
      callerSessionId,
      change,
      automation: botAutomationFacts(automation),
      ...(automation.bot ? { resultsTo: automation.bot.resultsTo } : {}),
      ...(automation.bot?.runsIn === 'new' && automation.bot.agentSetup
        ? { agentSetup: automation.bot.agentSetup }
        : {}),
      host
    })
  } catch {
    // Best-effort transcript card: never fail the remote automation save.
  }
}
