import type {
  AgentSessionProviderRemoteControlChoice,
  AgentSessionProviderRemoteControlResult
} from '../../../../shared/agent-session/remote-control/agent-session-provider-remote-control'
import type { ReadContext } from './structured-agent-session-conversation-reads'

/** Saved on the chat for every device and its next start; a running child follows at once.
 *  Without a choice it only reads. */
export async function providerRemoteControl(
  context: () => ReadContext,
  sessionId: string,
  choice: AgentSessionProviderRemoteControlChoice | undefined
): Promise<AgentSessionProviderRemoteControlResult> {
  const saved = context().deps.store.getRecord(sessionId)
  const adapter = saved && context().deps.agents.registration(saved.provider)?.adapter
  if (!adapter?.setProviderRemoteControl) {
    return { status: 'unsupported' }
  }
  await context().conversation(sessionId)
  return context().serialize(sessionId, async () => {
    const { deps, sessions, publishStatus } = context()
    let live = false
    if (choice) {
      await deps.store.updateRecord(sessionId, { kind: 'provider-remote-control', choice })
      live = adapter.setProviderRemoteControl?.(sessionId, choice === 'on') === true
      publishStatus(sessionId)
    }
    const record = deps.store.getRecord(sessionId)
    const link = sessions.get(sessionId)?.child?.providerRemoteControl
    return {
      status: 'ok' as const,
      ...(record?.providerRemoteControl ? { choice: record.providerRemoteControl } : {}),
      live,
      ...(link ? { link } : {})
    }
  })
}
