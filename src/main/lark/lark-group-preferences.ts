import { deleteForApp, pairKey } from './lark-state-codec'

export type LarkGroup = { appId: string; chatId: string; installationId?: string }

export class LarkGroupPreferences {
  private readonly groups = new Map<string, LarkGroup>()
  private readonly pending = new Set<LarkGroup>()

  restore(groups: LarkGroup[] = []): void {
    for (const group of groups) {
      this.groups.set(pairKey(group.appId, group.chatId), group)
    }
  }

  snapshot(): LarkGroup[] {
    return [...this.groups.values()]
  }

  prefersThread(appId: string, chatId: string, installationId?: string): boolean {
    const group = this.groups.get(pairKey(appId, chatId))
    return !!group && group.installationId === installationId
  }

  purge(appId: string): boolean {
    let changed = deleteForApp(this.groups, appId)
    for (const group of this.pending) {
      if (group.appId === appId) {
        this.pending.delete(group)
        changed = true
      }
    }
    return changed
  }

  async save(
    input: LarkGroup,
    mode: 'quote' | 'thread',
    previous: Promise<void>,
    write: (groups: LarkGroup[]) => Promise<void>
  ): Promise<void> {
    const group = { ...input }
    const key = pairKey(group.appId, group.chatId)
    const apply = (groups: Map<string, LarkGroup>) => {
      if (!this.pending.has(group)) {
        throw new Error('Lark installation disconnected')
      }
      if (mode === 'thread') {
        groups.set(key, group)
      } else {
        groups.delete(key)
      }
    }
    this.pending.add(group)
    try {
      await previous
      const staged = new Map(this.groups)
      apply(staged)
      await write([...staged.values()])
      // A purge can revoke the change while the snapshot is being written.
      apply(this.groups)
    } finally {
      this.pending.delete(group)
    }
  }
}
