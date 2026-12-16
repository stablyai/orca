import { useSyncExternalStore } from 'react'
import {
  readBotHostListed,
  readBotHostState,
  readHostBots,
  subscribeToBotChanges
} from '@/lib/bot-catalog-snapshot'
import { botRefKey } from '@/lib/bot-hosts'
import { onRuntimeEnvironmentsRetired } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { useAppStore } from '@/store'
import { selectFolderWorkspaceOnHost } from '@/store/folder-workspaces/folder-workspace-record-index'
import type { Bot } from '../../../../../shared/bot-types'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { BotHome } from './bot-home-files'
import type { BotHomeFile, BotHomeFileWrite } from './use-bot-home-file'

export type SoulOwner = Pick<Bot, 'id' | 'hostId' | 'createdAt' | 'folderWorkspaceId'> & {
  key: string
  folderPath: string
}

export function soulOwner(bot: Bot, { folderPath }: BotHome): SoulOwner {
  const { id, hostId, createdAt, folderWorkspaceId } = bot
  const key = JSON.stringify([botRefKey(bot), createdAt, folderWorkspaceId, folderPath])
  return { key, id, hostId, createdAt, folderWorkspaceId, folderPath }
}

type SoulSave = BotHomeFileWrite | 'stale'

type SoulDraft = {
  owner: SoulOwner
  base: string
  edit: { text: string }
  pending: { text: string; saved: Promise<SoulSave> } | null
  failed: boolean
}

// Leaving for another tab or a deep link can unmount the editor before a write settles.
const drafts = new Map<string, SoulDraft>()
const listeners = new Set<() => void>()
let stopWatchingBots: (() => void) | null = null

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function isListed(owner: SoulOwner): boolean {
  const bot = readHostBots(owner.hostId).find(({ id }) => id === owner.id)
  return bot?.folderWorkspaceId === owner.folderWorkspaceId && bot.createdAt === owner.createdAt
}

function watchOwners(): () => void {
  const stopListing = subscribeToBotChanges(() => {
    for (const { owner } of drafts.values()) {
      if (
        readBotHostState(owner.hostId) === null ||
        (readBotHostListed(owner.hostId) && !isListed(owner))
      ) {
        publish(owner, null)
      }
    }
  })
  // A paired computer can be replaced under the same id without disappearing from the list.
  const stopRetirement = onRuntimeEnvironmentsRetired((ids) => {
    const retired = new Set<string>(ids.map(toRuntimeExecutionHostId))
    for (const { owner } of drafts.values()) {
      if (retired.has(owner.hostId)) {
        publish(owner, null)
      }
    }
  })
  return () => {
    stopListing()
    stopRetirement()
  }
}

function publish(owner: SoulOwner, next: SoulDraft | null): void {
  if (next) {
    drafts.set(owner.key, next)
    stopWatchingBots ??= watchOwners()
  } else {
    drafts.delete(owner.key)
    if (!drafts.size) {
      stopWatchingBots?.()
      stopWatchingBots = null
    }
  }
  listeners.forEach((listener) => listener())
}

function save(
  draft: SoulDraft,
  write: BotHomeFile['write'],
  overwrite?: string
): Promise<SoulSave> {
  const { owner, edit } = draft
  const current = drafts.get(owner.key)
  if (current?.edit !== edit) {
    return Promise.resolve('stale')
  }
  if (current.pending) {
    const { text, saved } = current.pending
    if (text === edit.text) {
      return saved
    }
    // A newer edit can build on the in-flight text only once that text really landed.
    return saved.then((result) => (result === 'saved' ? save(draft, write) : result))
  }
  const home = selectFolderWorkspaceOnHost(
    useAppStore.getState(),
    owner.folderWorkspaceId,
    owner.hostId
  )
  if (
    !isListed(owner) ||
    readBotHostState(owner.hostId) !== 'live' ||
    home?.folderPath !== owner.folderPath
  ) {
    publish(owner, { ...current, failed: true })
    return Promise.resolve('failed')
  }
  const saved: Promise<SoulSave> = write(edit.text, overwrite ?? current.base).then((result) => {
    const latest = drafts.get(owner.key)
    if (latest?.pending?.saved !== saved) {
      return 'stale'
    }
    const ok = result === 'saved'
    if (ok && latest.edit.text === edit.text) {
      publish(owner, null)
    } else {
      publish(owner, { ...latest, pending: null, failed: !ok, base: ok ? edit.text : latest.base })
    }
    return result
  })
  publish(owner, { ...current, pending: { text: edit.text, saved }, failed: false })
  return saved
}

export function useBotSoulDraft(owner: SoulOwner, file: BotHomeFile & { disk: string }) {
  const current = useSyncExternalStore(subscribe, () => drafts.get(owner.key))
  const saving = current?.pending?.text ?? null
  return {
    text: current?.edit.text ?? file.disk,
    dirty: !!current,
    saving,
    failed: current?.failed ?? false,
    conflict:
      !!current &&
      file.disk !== current.base &&
      file.disk !== saving &&
      file.disk !== current.edit.text,
    change(text: string) {
      if (drafts.get(owner.key) !== current || (!current && !isListed(owner))) {
        return
      }
      publish(
        owner,
        text === file.disk && !current?.pending
          ? null
          : {
              owner,
              edit: { text },
              base: current?.base ?? file.disk,
              pending: current?.pending ?? null,
              failed: false
            }
      )
    },
    discard() {
      if (drafts.get(owner.key) === current && !current?.pending) {
        publish(owner, null)
      }
    },
    save(overwrite?: string): Promise<SoulSave> {
      return current ? save(current, file.write, overwrite) : Promise.resolve('saved')
    }
  }
}
