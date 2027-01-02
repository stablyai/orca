// The host's two shared fallback lists, bot chats' and workers', as Settings reads and edits them.
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import type { HostSettingsReply } from '#shared/rpc-contract/client-ui/client-settings-rpc-results'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import {
  hostAcceptsSettingWrite,
  readHostOwnedSetting,
  resolveHostOwnedSetting,
  type HostOwnedSettings
} from '#shared/settings/host-owned-settings'
import { errorMessage } from '#shared/errors/error-message'
import {
  readSharedFallbackEntries,
  readSharedWorkerFallbackEntries,
  sharedFallbackSettingsUpdate,
  withUnknownSharedFallbackEntries,
  withUnknownSharedWorkerFallbackEntries,
  type FallbackAgentEntry
} from '#shared/bots/fallback/fallback-agent-entries'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import {
  getHostSettingUpdateFailedMessage,
  useServerSettingValue,
  useSettingsHostLabel
} from '../host-scope/use-host-setting'
import { usePendingSettingValue } from './use-pending-setting-value'

export type SharedFallbackList = {
  list: FallbackAgentEntry[]
  edit: (next: FallbackAgentEntry[]) => void
  state: 'loading' | 'ready' | 'unsupported' | 'error'
  readOnly: boolean
  /** Saved entries of agents this build does not know; kept after the shown rows, so they take up
   *  rows of the cap too. */
  hidden: number
}

type SavedLists = Partial<
  Pick<
    HostOwnedSettings,
    | 'sharedFallbackAgents'
    | 'sharedFallbackEntries'
    | 'sharedWorkerFallbackAgents'
    | 'sharedWorkerFallbackEntries'
  >
>
type HostLists = { saved: SavedLists; chatWritable: boolean; workerWritable: boolean }

/** All four fields of one reply: one write can change both lists, so they are only read together. */
function readHostLists(settings: HostSettingsReply): HostLists {
  return {
    saved: {
      sharedFallbackAgents: readHostOwnedSetting(settings, 'sharedFallbackAgents'),
      sharedFallbackEntries: readHostOwnedSetting(settings, 'sharedFallbackEntries'),
      sharedWorkerFallbackAgents: readHostOwnedSetting(settings, 'sharedWorkerFallbackAgents'),
      sharedWorkerFallbackEntries: readHostOwnedSetting(settings, 'sharedWorkerFallbackEntries')
    },
    chatWritable: hostAcceptsSettingWrite(settings, 'sharedFallbackEntries'),
    workerWritable: hostAcceptsSettingWrite(settings, 'sharedWorkerFallbackEntries')
  }
}

const localLists = (settings: GlobalSettings): HostLists => ({
  saved: {
    sharedFallbackAgents: resolveHostOwnedSetting(settings, 'sharedFallbackAgents'),
    sharedFallbackEntries: resolveHostOwnedSetting(settings, 'sharedFallbackEntries'),
    sharedWorkerFallbackAgents: resolveHostOwnedSetting(settings, 'sharedWorkerFallbackAgents'),
    sharedWorkerFallbackEntries: resolveHostOwnedSetting(settings, 'sharedWorkerFallbackEntries')
  },
  chatWritable: true,
  workerWritable: true
})

export function useSharedFallbackLists(
  settings: GlobalSettings,
  hostScope: SettingsHostScope
): { chat: SharedFallbackList; worker: SharedFallbackList; hostLabel: string } {
  const t = useTranslate()
  const { target } = hostScope
  const hostLabel = useSettingsHostLabel(target)
  const updateFailedMessage = getHostSettingUpdateFailedMessage(hostLabel, t)
  const environmentId = target.kind === 'environment' ? target.environmentId : null
  const remote = useServerSettingValue({ environmentId, read: readHostLists, updateFailedMessage })
  const lists: typeof remote.setting = environmentId
    ? remote.setting
    : { state: 'ready', value: localLists(settings) }
  const value = lists.state === 'ready' ? lists.value : null
  const saved = value?.saved ?? {}

  const stateWhen = (supported: boolean): SharedFallbackList['state'] =>
    lists.state === 'ready' && !supported ? 'unsupported' : lists.state
  const chatSupported =
    saved.sharedFallbackAgents !== undefined && saved.sharedFallbackEntries !== undefined
  const workerSupported =
    saved.sharedWorkerFallbackAgents !== undefined &&
    saved.sharedWorkerFallbackEntries !== undefined &&
    // A host that never saved workers a list of their own shows them the bot-chat one.
    (saved.sharedWorkerFallbackAgents !== null || chatSupported)

  const write = async (
    updates: Pick<GlobalSettings, 'sharedFallbackEntries' | 'sharedWorkerFallbackEntries'>
  ): Promise<void> => {
    if (environmentId) {
      // Shows what the host will save, the old list it keeps for workers included.
      const shown = value && {
        ...value,
        saved: { ...saved, ...sharedFallbackSettingsUpdate(updates, saved) }
      }
      await remote.update(updates, shown ?? undefined)
      return
    }
    try {
      await appStoreActions.updateSettingsOrThrow(updates)
    } catch (error) {
      toast.error(updateFailedMessage, { description: errorMessage(error) })
    }
  }
  const scope = JSON.stringify(target)
  const [chatList, editChat] = usePendingSettingValue(
    readSharedFallbackEntries(saved),
    (next) => write({ sharedFallbackEntries: withUnknownSharedFallbackEntries(saved, next) }),
    scope
  )
  const [workerList, editWorker] = usePendingSettingValue(
    workerSupported ? readSharedWorkerFallbackEntries(saved) : [],
    (next) =>
      write({ sharedWorkerFallbackEntries: withUnknownSharedWorkerFallbackEntries(saved, next) }),
    scope
  )
  return {
    hostLabel,
    chat: {
      list: chatList,
      edit: editChat,
      state: stateWhen(chatSupported),
      readOnly: value?.chatWritable === false,
      hidden: withUnknownSharedFallbackEntries(saved, []).length
    },
    worker: {
      list: workerList,
      edit: editWorker,
      state: stateWhen(workerSupported),
      readOnly: value?.workerWritable === false,
      hidden: withUnknownSharedWorkerFallbackEntries(saved, []).length
    }
  }
}
