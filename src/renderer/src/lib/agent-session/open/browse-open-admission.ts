import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  StructuredSessionOpenResult,
  StructuredSessionOpenTab,
  StructuredSessionOpenTarget
} from '../../../../../shared/agent-session/view/open-structured-agent-session'

type Participant = {
  current: () => boolean
  present: (result: StructuredSessionOpenResult, owner: RuntimeClientTarget) => void
}

export function createBrowseOpenAdmission(initiator: Participant) {
  type Result = StructuredSessionOpenResult
  type Opened = Extract<Result, { kind: 'opened' }>
  type Entry = Participant & { receipt?: Opened }
  const owner: Entry = { ...initiator }
  const participants = [owner]
  let receipt: Opened | undefined
  const forParticipant = (entry: Entry, result: Result): Result =>
    entry.current() || entry.receipt ? result : { kind: 'superseded' }
  return {
    join: (participant: Participant) => {
      const entry: Entry = { ...participant }
      participants.push(entry)
      return (result: Result) => forParticipant(entry, result)
    },
    current: () => participants.some((participant) => participant.current()),
    present: (result: Result, ownerTarget: RuntimeClientTarget) =>
      participants.find((participant) => participant.current())?.present(result, ownerTarget),
    activate: (
      tab: StructuredSessionOpenTab,
      target: StructuredSessionOpenTarget,
      perform: () => boolean
    ) => {
      const wanted = participants.filter((participant) => participant.current())
      if (wanted.length === 0) {
        return false
      }
      const activated = perform()
      // Why: this synchronous activation can itself dismiss a wanted history dialog.
      if (activated) {
        const completed: Opened = {
          kind: 'opened',
          target: { ...target, agent: tab.agent ?? target.agent },
          tab
        }
        receipt = completed
        for (const participant of wanted) {
          participant.receipt = completed
        }
      }
      return activated
    },
    settle: (result: Result): Result =>
      result.kind === 'superseded' && receipt ? receipt : result,
    forInitiator: (result: Result): Result => forParticipant(owner, result)
  }
}
