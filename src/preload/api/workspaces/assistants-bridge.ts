import { ipcRenderer } from 'electron'
import type {
  AssistantAddArgs,
  AssistantRecord,
  AssistantRemoveArgs
} from '../../../shared/assistants/assistant-types'

export type AssistantsApi = {
  add: (args: AssistantAddArgs) => Promise<AssistantRecord>
  remove: (args: AssistantRemoveArgs) => Promise<void>
}

export const assistantsApi: AssistantsApi = {
  add: (args) => ipcRenderer.invoke('assistants:add', args),
  remove: (args) => ipcRenderer.invoke('assistants:remove', args)
}
