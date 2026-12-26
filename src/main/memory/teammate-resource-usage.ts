// A teammate's terminals and chats on this computer, as the owner's Resource Manager shows them: one
// group per teammate, named by their share row, addressed by opaque ids so no `person:` key leaves main.
import type {
  ChatAgentMemory,
  SessionMemory,
  TeammateMemory
} from '../../shared/diagnostics/process-stats-types'
import type { Bot } from '../../shared/bot-types'
import { teammatePersonName } from '../../shared/bots/chats/bot-home-of'
import { teammateOfPtyId } from '../runtime/terminal/records/pty-audience'
import { teamSharingOn } from '../bots/team-share/team-sharing-switch'
import type { PtyRegistration } from './pty-registry'
import { pushMemoryHistorySample, readMemoryHistory } from './memory-snapshot-buckets'
import { clampMemoryMetric, optionalCommitField } from './memory-snapshot-values'

type Teammate = { botId: string; accountId: string }
type Usage = { cpu: number; memory: number; privateMemory: number }

const HANDLE_PREFIX = 'teammate-terminal:'
const handleByPty = new Map<string, string>()
const ptyByHandle = new Map<string, string>()
let nextHandle = 0

/** The opaque id a teammate's terminal goes out as, the same for as long as it is registered. */
function terminalHandle(ptyId: string): string {
  let handle = handleByPty.get(ptyId)
  if (!handle) {
    handle = `${HANDLE_PREFIX}${++nextHandle}`
    handleByPty.set(ptyId, handle)
    ptyByHandle.set(handle, ptyId)
  }
  return handle
}

/** The PTY a `pty:kill` id names: a teammate terminal's handle resolves to its PTY while it is still
 *  sampled; any other id is the PTY itself. */
export function ptyIdOfKillTarget(id: string): string {
  if (!id.startsWith(HANDLE_PREFIX)) {
    return id
  }
  const ptyId = ptyByHandle.get(id)
  if (!ptyId) {
    throw new Error('Invalid PTY provider id')
  }
  return ptyId
}

function forgetEndedTerminals(live: ReadonlySet<string>): void {
  for (const [ptyId, handle] of handleByPty) {
    if (!live.has(ptyId)) {
      handleByPty.delete(ptyId)
      ptyByHandle.delete(handle)
    }
  }
}

/** What the runtime knows of a teammate's chats and terminals; it installs this, so the collector
 *  never imports the runtime's chat graph. */
export type TeammateResourceReader = {
  /** The teammate whose own tab a chat in that workspace is; null for the owner's. */
  chatTeammate: (agentSessionId: string, worktreeId: string) => Teammate | null
  /** A terminal's name as its tab shows it (a rename, else its title); null when it has none. */
  terminalLabel: (ptyId: string) => string | null
}

let reader: TeammateResourceReader = { chatTeammate: () => null, terminalLabel: () => null }

export function setTeammateResourceReader(next: TeammateResourceReader): void {
  reader = next
}

const historyKey = (accountId: string): string => `\u0000teammate:${accountId}`

type Group = Usage & {
  teammate: Teammate
  sessions: SessionMemory[]
  chats?: ChatAgentMemory[]
}

/** Collects one sample's teammate groups, keyed by account. */
export class TeammateUsage {
  private readonly groups = new Map<string, Group>()
  readonly totals: Usage = { cpu: 0, memory: 0, privateMemory: 0 }

  constructor(private readonly hasPrivateMemory: boolean) {}

  private groupOf(teammate: Teammate): Group {
    let group = this.groups.get(teammate.accountId)
    if (!group) {
      group = { teammate, cpu: 0, memory: 0, privateMemory: 0, sessions: [] }
      this.groups.set(teammate.accountId, group)
    }
    return group
  }

  private add(group: Group, usage: Usage): void {
    for (const target of [group, this.totals]) {
      target.cpu += usage.cpu
      target.memory += usage.memory
      target.privateMemory += usage.privateMemory
    }
  }

  addTerminal(pty: PtyRegistration, usage: Usage): void {
    const teammate = teammateOfPtyId(pty.ptyId, pty)
    if (!teammate) {
      return
    }
    const group = this.groupOf(teammate)
    this.add(group, usage)
    const label = reader.terminalLabel(pty.ptyId)
    group.sessions.push({
      sessionId: terminalHandle(pty.ptyId),
      paneKey: null,
      ...(label ? { label } : {}),
      pid: pty.pid ?? 0,
      cpu: clampMemoryMetric(usage.cpu),
      memory: clampMemoryMetric(usage.memory),
      ...optionalCommitField(this.hasPrivateMemory, usage.privateMemory)
    })
  }

  /** Counts a chat's process tree as its teammate's when it is one's; false for the owner's. */
  takeChat(
    agentSessionId: string,
    chat: { worktreeId: string; agent: string; name: string | null },
    usage: Usage
  ): boolean {
    if (!teamSharingOn()) {
      return false
    }
    const teammate = reader.chatTeammate(agentSessionId, chat.worktreeId)
    if (!teammate) {
      return false
    }
    const group = this.groupOf(teammate)
    this.add(group, usage)
    ;(group.chats ??= []).push({
      agentSessionId,
      agent: chat.agent,
      name: chat.name,
      cpu: clampMemoryMetric(usage.cpu),
      memory: clampMemoryMetric(usage.memory)
    })
    return true
  }

  /** The groups, named from the share rows, with this sample in their history; absent when empty. */
  finish(
    teammatePtys: readonly PtyRegistration[],
    bots: () => readonly Bot[],
    now: number
  ): TeammateMemory[] | undefined {
    forgetEndedTerminals(new Set(teammatePtys.map((pty) => pty.ptyId)))
    if (!teamSharingOn() || this.groups.size === 0) {
      return undefined
    }
    const named = bots()
    return [...this.groups.values()].map(({ teammate, privateMemory, ...group }) => {
      pushMemoryHistorySample(historyKey(teammate.accountId), group.memory, now)
      return {
        ...group,
        cpu: clampMemoryMetric(group.cpu),
        memory: clampMemoryMetric(group.memory),
        ...optionalCommitField(this.hasPrivateMemory, privateMemory),
        teammateId: teammate.accountId,
        name: teammatePersonName(named, teammate),
        history: readMemoryHistory(historyKey(teammate.accountId))
      }
    })
  }
}
