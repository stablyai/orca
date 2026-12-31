import { pooledProviderRelayChat } from '../../../provider-relay/provider-relay-pooled-chats'
import { providerRelayReattached } from '../../../provider-relay/app-provider-relays'
import type {
  StructuredAgentSessionHostDeps,
  StructuredAgentSessionHostSession
} from '../host/structured-agent-session-host-types'
import { confirmStructuredAgentSessionIdle } from '../termination/structured-agent-session-detached-jobs'

/** `launchTools`, also due for a bot's own Claude or Codex kept from before this run of Orca: the
 *  opening text it holds may be old. Its replacement isn't a kept one, so this happens once. */
export function launchToolsOrKeptOpening(
  deps: StructuredAgentSessionHostDeps,
  sessions: ReadonlyMap<string, StructuredAgentSessionHostSession>
): NonNullable<StructuredAgentSessionHostDeps['launchTools']> {
  const { launchTools, store } = deps
  const mayBeOld = (id: string): boolean => {
    const record = store.getRecord(id)
    return (
      // Jobs left running can't be told on Windows.
      process.platform !== 'win32' &&
      (record?.provider === 'claude' || record?.provider === 'codex') &&
      // A worker in a bot's home was never given the bot's opening text.
      !!deps.turnContext?.launchedInstructions?.(id) &&
      deps.ephemeralSession?.(id) !== true &&
      pooledProviderRelayChat(id) === undefined &&
      providerRelayReattached(id)
    )
  }
  // What ends with the agent though no turn, prompt or child work shows it. A resume brings back
  // Claude's scheduled prompts, but not a wakeup, which only its saved call tells of.
  const atRest = async (id: string): Promise<boolean> => {
    const reads = sessions.get(id)?.journal.reads
    let busy = (await reads?.threadGoalSource())?.goal?.status === 'active'
    await reads?.visitItems({ kinds: ['tool-call'], outputs: 'preview' }, (_id, _at, body) => {
      busy ||= body.kind === 'tool-call' && body.name === 'ScheduleWakeup'
    })
    return !busy && (await confirmStructuredAgentSessionIdle(deps, id)) === 'idle'
  }
  return {
    outdated: (id) => launchTools?.outdated(id) === true || mayBeOld(id),
    changed: async (id) =>
      (await launchTools?.changed(id)) === true ||
      (mayBeOld(id) && (await atRest(id).catch(() => false)))
  }
}
