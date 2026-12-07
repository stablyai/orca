import { randomUUID } from 'node:crypto'
import { ipcMain } from 'electron'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { isNativeChatAgent } from '../../shared/agent-launch/permissions/agent-chat-permission-support'
import type { AssistantRecord } from '../../shared/assistants/assistant-types'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import type { ProjectGroup } from '../../shared/project/groups/project-group-types'
import type { FolderWorkspaceCreateResult } from '../../shared/folder-workspaces/folder-workspace-create'
import type { RuntimeGroupFolderCreateInput } from '../runtime/workspaces/creation/runtime-group-folder-setup'
import { agentHostName } from '../../shared/agent-launch/catalog/agent-host-name'
import { assistantsRootFolder, isAssistantsProjectGroup } from './assistants-root'

type AssistantStore = {
  getSettings(): Pick<GlobalSettings, 'assistants'>
  updateSettings(updates: Partial<GlobalSettings>, options?: { notifyListeners?: boolean }): unknown
  getProjectGroups(): ProjectGroup[]
  createProjectGroup(input: {
    name: string
    parentPath?: string | null
    createdFrom?: ProjectGroup['createdFrom']
  }): ProjectGroup
}

type AssistantRuntime = {
  createFolderWorkspace(input: RuntimeGroupFolderCreateInput): Promise<FolderWorkspaceCreateResult>
  deleteFolderWorkspace(
    folderWorkspaceId: string,
    options: { discardUnsavedDrafts?: boolean }
  ): Promise<unknown>
}

const AddArgs = lazyZodSchema(() =>
  z.object({ agent: z.string().refine(isNativeChatAgent), folderPath: z.string().trim().min(1) })
)
const RemoveArgs = lazyZodSchema(() => z.object({ id: z.string().min(1) }))

function assistantsGroup(store: AssistantStore): ProjectGroup {
  const root = assistantsRootFolder()
  return (
    store.getProjectGroups().find((group) => isAssistantsProjectGroup(group, root)) ??
    store.createProjectGroup({ name: 'Assistants', parentPath: root, createdFrom: 'manual' })
  )
}

/** Pins an agent: a folder workspace on the user's folder, opened as that agent's chats. */
export async function addAssistant(
  store: AssistantStore,
  runtime: AssistantRuntime,
  rawArgs: unknown
): Promise<AssistantRecord> {
  const parsed = AddArgs.safeParse(rawArgs)
  if (!parsed.success || !isNativeChatAgent(parsed.data.agent)) {
    throw new Error('invalid_assistant_add_args')
  }
  const { agent, folderPath } = parsed.data
  const { folderWorkspace } = await runtime.createFolderWorkspace({
    projectGroupId: assistantsGroup(store).id,
    name: agentHostName(agent),
    folderPath,
    createdWithAgent: agent,
    agentLaunchMode: 'structured',
    creatorProvenance: { kind: 'host' }
  })
  const record: AssistantRecord = { id: randomUUID(), agent, folderWorkspaceId: folderWorkspace.id }
  const assistants = [...(store.getSettings().assistants ?? []), record]
  store.updateSettings({ assistants }, { notifyListeners: true })
  return record
}

/** Unpins an assistant and forgets its workspace; the folder and its files stay. */
export async function removeAssistant(
  store: AssistantStore,
  runtime: AssistantRuntime,
  rawArgs: unknown
): Promise<void> {
  const parsed = RemoveArgs.safeParse(rawArgs)
  if (!parsed.success) {
    throw new Error('invalid_assistant_remove_args')
  }
  const current = store.getSettings().assistants ?? []
  const record = current.find((entry) => entry.id === parsed.data.id)
  if (!record) {
    return
  }
  store.updateSettings(
    { assistants: current.filter((entry) => entry !== record) },
    { notifyListeners: true }
  )
  await runtime.deleteFolderWorkspace(record.folderWorkspaceId, { discardUnsavedDrafts: true })
}

export function registerAssistantHandlers(store: AssistantStore, runtime: AssistantRuntime): void {
  ipcMain.handle('assistants:add', (_event, args: unknown) => addAssistant(store, runtime, args))
  ipcMain.handle('assistants:remove', (_event, args: unknown) =>
    removeAssistant(store, runtime, args)
  )
}
