import { ipcRenderer } from 'electron'
import type {
  CustomBotGroupsApi,
  CustomBotGroupsConfig,
  CustomBotGroupsReadResult
} from '../../shared/bots/custom-bot-groups'

export const customBotGroupsApi: CustomBotGroupsApi = {
  read: () => ipcRenderer.invoke('customBotGroups:read'),
  save: (config: CustomBotGroupsConfig) => ipcRenderer.invoke('customBotGroups:save', config),
  onChanged: (callback) => {
    const listener = (_event: unknown, payload: CustomBotGroupsReadResult): void => {
      callback(payload)
    }
    ipcRenderer.on('customBotGroups:changed', listener)
    return () => ipcRenderer.removeListener('customBotGroups:changed', listener)
  }
}
