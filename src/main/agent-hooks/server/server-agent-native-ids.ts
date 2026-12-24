import type { SleepingAgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-resume'
import { isReverseLookupUnavailable } from '../identity/agent-identity-worker-protocol'
import { sleepingRecordOfKey } from '../identity/sleeping-agent-records'
import { AgentHookServerAgentIdentities } from './server-agent-identities'

type SleepingAgentSighting = Pick<
  SleepingAgentSessionRecord,
  'agent' | 'providerSession' | 'connectionId'
>

export abstract class AgentHookServerAgentNativeIds extends AgentHookServerAgentIdentities {
  /** Terminal agent `id`'s provider session id from the saved sleeping record of its complete
   *  persisted provider key. Metadata only, so unlike a transcript read it also answers for a WSL
   *  key; null when no record names it or the store cannot answer. Live rows are left out: an open
   *  pane already names the id through its place, and a resume-only row of an exited agent has no
   *  place, so it must not supply one. */
  async terminalAgentProviderSessionId(
    id: string,
    readSleeping: () => Readonly<Record<string, SleepingAgentSighting>>
  ): Promise<string | null> {
    const authority = this.agentIdentities.authority()
    const linked = await this.agentIdentities.providerKeyOf(id)
    if (
      authority !== this.agentIdentities.generation ||
      !linked ||
      isReverseLookupUnavailable(linked) ||
      !linked.key
    ) {
      return null
    }
    const { key } = linked
    // A WSL record proves its distro through its connection id, so its guest path is expected;
    // a distro-less record with a guest path may be a WSL agent and never names a native key.
    const nativeOnWindows = process.platform === 'win32' && key.wslDistro === ''
    return sleepingRecordOfKey(readSleeping(), key, nativeOnWindows)?.providerSession.id ?? null
  }
}
