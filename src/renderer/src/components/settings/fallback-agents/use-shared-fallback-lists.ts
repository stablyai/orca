// The host's two shared fallback lists, bot chats' and workers', as Settings reads and edits them.
import { useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import {
  readSharedFallbackEntries,
  readSharedWorkerFallbackEntries,
  sharedFallbackSettingWrite,
  sharedWorkerFallbackSettingWrite,
  type FallbackAgentEntry
} from '#shared/bots/fallback/fallback-agent-entries'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import {
  getHostSettingUpdateFailedMessage,
  useHostSetting,
  useSettingsHostLabel
} from '../host-scope/use-host-setting'
import { pendingWrittenFallbackNames, type WrittenFallbackNames } from './fallback-agent-list-edit'
import { usePendingSettingValue } from './use-pending-setting-value'

export type SharedFallbackList = {
  list: FallbackAgentEntry[]
  edit: (next: FallbackAgentEntry[]) => void
  state: 'loading' | 'ready' | 'unsupported' | 'error'
  readOnly: boolean
}

/** The same write changed the agent names, which a server's reply only gives the entries' reader.
 *  Until the names' re-read brings a change, they are the ones the host wrote, not the stale ones. */
function useWrittenNames<T extends readonly string[] | null>(
  scope: string,
  readNames: T
): [T | string[], (stale: T, names: string[]) => void] {
  const [written, setWritten] = useState<WrittenFallbackNames>()
  const pending = pendingWrittenFallbackNames(written, scope, readNames)
  if (pending !== written) {
    setWritten(pending)
  }
  return [
    pending ? pending.names : readNames,
    (stale, names) => setWritten({ scope, stale: JSON.stringify(stale), names })
  ]
}

function stateOf(...settings: { state: string }[]): SharedFallbackList['state'] {
  for (const state of ['unsupported', 'error', 'loading'] as const) {
    if (settings.some((setting) => setting.state === state)) {
      return state
    }
  }
  return 'ready'
}

export function useSharedFallbackLists(
  settings: GlobalSettings,
  hostScope: SettingsHostScope
): { chat: SharedFallbackList; worker: SharedFallbackList; hostLabel: string } {
  const t = useTranslate()
  const hostLabel = useSettingsHostLabel(hostScope.target)
  const hostSetting = {
    owner: hostScope.target,
    localSettings: settings,
    // The throwing variant, so a failed local save shows the toast instead of only logging.
    updateLocalSettings: appStoreActions.updateSettingsOrThrow,
    updateFailedMessage: getHostSettingUpdateFailedMessage(hostLabel, t)
  }
  // Edits write the entries, and the host names their agents itself.
  const chatNames = useHostSetting({ ...hostSetting, settingKey: 'sharedFallbackAgents' })
  const chatEntries = useHostSetting({ ...hostSetting, settingKey: 'sharedFallbackEntries' })
  const workerNames = useHostSetting({ ...hostSetting, settingKey: 'sharedWorkerFallbackAgents' })
  const workerEntries = useHostSetting({
    ...hostSetting,
    settingKey: 'sharedWorkerFallbackEntries'
  })
  const scope = JSON.stringify(hostScope.target)
  const readChatNames = chatNames.setting.state === 'ready' ? chatNames.setting.value : []
  const readWorkerNames = workerNames.setting.state === 'ready' ? workerNames.setting.value : null
  const [chatNamesNow, wroteChatNames] = useWrittenNames(scope, readChatNames)
  const [workerNamesNow, wroteWorkerNames] = useWrittenNames(scope, readWorkerNames)
  const saved = {
    sharedFallbackAgents: chatNamesNow,
    sharedFallbackEntries: chatEntries.setting.state === 'ready' ? chatEntries.setting.value : [],
    sharedWorkerFallbackAgents: workerNamesNow,
    sharedWorkerFallbackEntries:
      workerEntries.setting.state === 'ready' ? workerEntries.setting.value : []
  }
  const workerUnsaved = workerNamesNow === null

  const chatState = stateOf(chatNames.setting, chatEntries.setting)
  const workerState = workerUnsaved
    ? stateOf(
        workerNames.setting,
        workerEntries.setting,
        chatState === 'ready' ? { state: 'ready' } : { state: chatState }
      )
    : stateOf(workerNames.setting, workerEntries.setting)
  const [chatList, editChat] = usePendingSettingValue(
    chatState === 'ready' ? readSharedFallbackEntries(saved) : [],
    async (next) => {
      const stale = readChatNames
      if (await chatEntries.update(next)) {
        wroteChatNames(
          stale,
          sharedFallbackSettingWrite({ sharedFallbackEntries: next }).sharedFallbackAgents
        )
        chatNames.reread()
        // The host gave workers the old chat list as their own on this write.
        if (workerUnsaved) {
          workerNames.reread()
          workerEntries.reread()
        }
      }
    },
    scope
  )
  const [workerList, editWorker] = usePendingSettingValue(
    workerState === 'ready' ? readSharedWorkerFallbackEntries(saved) : [],
    async (next) => {
      const stale = readWorkerNames
      if (await workerEntries.update(next)) {
        const { sharedWorkerFallbackAgents } = sharedWorkerFallbackSettingWrite({
          sharedWorkerFallbackEntries: next
        })
        wroteWorkerNames(stale, sharedWorkerFallbackAgents)
        workerNames.reread()
      }
    },
    scope
  )
  return {
    hostLabel,
    chat: { list: chatList, edit: editChat, state: chatState, readOnly: chatEntries.readOnly },
    worker: {
      list: workerList,
      edit: editWorker,
      state: workerState,
      readOnly: workerEntries.readOnly
    }
  }
}
