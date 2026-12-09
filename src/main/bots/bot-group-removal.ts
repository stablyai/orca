import { botGroupRoomMembers, type BotGroupMember } from '../../shared/bots/bot-group'
import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'
import type { BotGroupRuntime } from './bot-group-runtime'
import { runRetirementAwareGroupOperation } from './bot-group-retiring'
import { repairBotGroupMembers } from './bot-group-agent-repair'

const deleting = new WeakMap<BotGroupRuntime['runtime'], Set<string>>()

export function botRemovalInProgress(groups: BotGroupRuntime, botId: string): boolean {
  return deleting.get(groups.runtime)?.has(botId) ?? false
}

export function undoBotRemoval(member: BotGroupMember): BotGroupMember {
  const {
    retirementRemoval: _removal,
    retirementRemovalStartedRetirement: started,
    ...rest
  } = member
  if (!started) {
    return rest
  }
  const { retiring: _retiring, retirementFailureTracked: _tracked, ...active } = rest
  return active
}

/** A deleted bot leaves every room as a membership removal would. */
export async function removeBotFromGroups(
  groups: BotGroupRuntime,
  botId: string
): Promise<(committed?: boolean) => Promise<void>> {
  let active = deleting.get(groups.runtime)
  if (!active) {
    active = new Set()
    deleting.set(groups.runtime, active)
  }
  active.add(botId)
  const markedGroups: string[] = []
  const newlyMarked = new Map<string, Set<string>>()
  const rollback = async () => {
    await Promise.all(
      markedGroups.map((id) =>
        runKeyedSerializedOperation(groups.queues, id, async () => {
          const previous = groups.store.get(id)
          const sessions = newlyMarked.get(id)
          const undo = (members: BotGroupMember[]) =>
            members.map((member) =>
              sessions?.has(member.sessionId) && member.retirementRemoval
                ? undoBotRemoval(member)
                : member
            )
          groups.store.put({
            ...previous,
            members: undo(previous.members),
            ...(previous.threads && {
              threads: previous.threads.map((thread) => ({
                ...thread,
                members: undo(thread.members)
              }))
            })
          })
          groups.changed(id)
        })
      )
    )
  }
  const repairMarkedGroups = (remainingOnly = false) => {
    for (const id of markedGroups) {
      void runRetirementAwareGroupOperation(groups, id, async () => {
        if (
          !remainingOnly ||
          botGroupRoomMembers(groups.store.get(id))
            .flat()
            .some((member) => member.retirementRemoval)
        ) {
          await repairBotGroupMembers(groups, id)
        }
      }).catch((error: unknown) => console.warn('[bot-groups] member removal failed', error))
    }
  }
  const results = await Promise.allSettled(
    groups.store.list().map(async ({ id }) => {
      const marked = await runKeyedSerializedOperation(groups.queues, id, async () => {
        const previous = groups.store.get(id)
        const sessions = new Set<string>()
        const mark = (members: BotGroupMember[]) =>
          members.map((member) => {
            if (member.botId !== botId || member.retirementRemoval) {
              return member
            }
            sessions.add(member.sessionId)
            return {
              ...member,
              retiring: true as const,
              retirementRemoval: true as const,
              ...(!member.retiring && {
                retirementFailureTracked: true as const,
                retirementRemovalStartedRetirement: true as const
              })
            }
          })
        if (
          !botGroupRoomMembers(previous)
            .flat()
            .some((member) => member.botId === botId)
        ) {
          return false
        }
        groups.store.put({
          ...previous,
          members: mark(previous.members),
          ...(previous.threads && {
            threads: previous.threads.map((thread) => ({
              ...thread,
              members: mark(thread.members)
            }))
          })
        })
        markedGroups.push(id)
        newlyMarked.set(id, sessions)
        groups.changed(id)
        return true
      })
      return marked
    })
  )
  const failure = results.find((result) => result.status === 'rejected')
  if (failure?.status === 'rejected') {
    try {
      await rollback()
    } finally {
      active.delete(botId)
    }
    repairMarkedGroups(true)
    throw failure.reason
  }
  return async (committed = true) => {
    if (!committed) {
      try {
        await rollback()
      } finally {
        active.delete(botId)
      }
      repairMarkedGroups(true)
      return
    }
    active.delete(botId)
    repairMarkedGroups()
  }
}
