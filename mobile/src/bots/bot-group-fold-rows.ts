import type { BotGroup } from '../../../src/shared/bots/bot-group'

export type BotGroupFoldChild =
  | { kind: 'items'; needsYou?: number }
  | { kind: 'thread'; id: string; title?: string }

export function countBotGroupItemsNeedingYou(
  group: Pick<BotGroup, 'members'>,
  counts: Readonly<Record<string, number>> | undefined
): number {
  let count = 0
  for (const id of new Set(group.members.map((member) => member.botId))) {
    count += counts?.[id] ?? 0
  }
  return count
}

export function botGroupFoldRows(
  group: Pick<BotGroup, 'threads'>,
  closedThreads: ReadonlySet<string> | undefined,
  needsYou: number | undefined
): BotGroupFoldChild[] {
  return [
    { kind: 'items', needsYou },
    ...(group.threads ?? []).flatMap((thread): BotGroupFoldChild[] =>
      closedThreads?.has(thread.id) ? [] : [{ kind: 'thread', id: thread.id, title: thread.title }]
    )
  ]
}

export function botGroupFoldChildKey(parent: string, child: BotGroupFoldChild): string {
  return child.kind === 'items'
    ? JSON.stringify(['group-items', parent])
    : JSON.stringify(['group-thread', parent, child.id])
}
