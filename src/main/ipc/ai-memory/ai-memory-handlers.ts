import { BrowserWindow, dialog } from 'electron'
import {
  aiMemoryCreateProjectInputSchema,
  aiMemoryExportInputSchema,
  aiMemoryGetStatusInputSchema,
  aiMemoryImportInputSchema,
  aiMemoryLinkRepoInputSchema,
  aiMemoryMaintenanceInputSchema,
  aiMemoryPickPathInputSchema,
  aiMemoryProjectRefSchema,
  aiMemoryReadPageInputSchema,
  aiMemorySearchInputSchema,
  aiMemorySetupInputSchema,
  aiMemoryUnlinkRepoInputSchema,
  aiMemoryUpdateConfigInputSchema,
  aiMemoryWritePageInputSchema
} from '../../../shared/ai-memory/ai-memory-schemas'
import { AiMemoryService, type OrcaKnownRepo } from '../../ai-memory/ai-memory-service'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'

export type AiMemoryHandlerDependencies = {
  getUserDataPath: () => string
  getKnownRepos: () => OrcaKnownRepo[]
}

export function registerAiMemoryHandlers(
  deps: AiMemoryHandlerDependencies,
  ipc: IpcHandleRegistrar
): void {
  const service = new AiMemoryService(deps.getUserDataPath(), deps.getKnownRepos)

  ipc.handle('aiMemory:getBootstrapSnapshot', () => service.getBootstrapSnapshot())

  ipc.handle('aiMemory:updateConfig', (_event, rawInput: unknown) => {
    const input = aiMemoryUpdateConfigInputSchema.parse(rawInput)
    return service.updateConfig(input)
  })

  ipc.handle('aiMemory:getStatus', (_event, rawInput: unknown) => {
    const input = rawInput ? aiMemoryGetStatusInputSchema.parse(rawInput) : {}
    return service.getStatus(input.providerConfig)
  })

  ipc.handle('aiMemory:listProjects', () => service.listProjects())

  ipc.handle('aiMemory:createProject', (_event, rawInput: unknown) => {
    const input = aiMemoryCreateProjectInputSchema.parse(rawInput)
    return service.createProject(input.workspace, input.project, input.repoPath)
  })

  ipc.handle('aiMemory:linkRepo', (_event, rawInput: unknown) => {
    const input = aiMemoryLinkRepoInputSchema.parse(rawInput)
    return service.linkRepo(input)
  })

  ipc.handle('aiMemory:unlinkRepo', (_event, rawInput: unknown) => {
    const input = aiMemoryUnlinkRepoInputSchema.parse(rawInput)
    return service.unlinkRepo(input)
  })

  ipc.handle('aiMemory:listPages', (_event, rawInput: unknown) => {
    const input = aiMemoryProjectRefSchema.parse(rawInput)
    return service.listPages(input.workspace, input.project)
  })

  ipc.handle('aiMemory:readPage', (_event, rawInput: unknown) => {
    const input = aiMemoryReadPageInputSchema.parse(rawInput)
    return service.readPage(input.workspace, input.project, input.path)
  })

  ipc.handle('aiMemory:writePage', (_event, rawInput: unknown) => {
    const input = aiMemoryWritePageInputSchema.parse(rawInput)
    return service.writePage(input)
  })

  ipc.handle('aiMemory:deletePage', (_event, rawInput: unknown) => {
    const input = aiMemoryReadPageInputSchema.parse(rawInput)
    return service.deletePage(input.workspace, input.project, input.path)
  })

  ipc.handle('aiMemory:search', (_event, rawInput: unknown) => {
    const input = aiMemorySearchInputSchema.parse(rawInput)
    return service.search(input.workspace, input.project, input.query, input.limit)
  })

  ipc.handle('aiMemory:exportMemory', (_event, rawInput: unknown) => {
    const input = aiMemoryExportInputSchema.parse(rawInput)
    return service.exportMemory(input)
  })

  ipc.handle('aiMemory:importMemory', (_event, rawInput: unknown) => {
    const input = aiMemoryImportInputSchema.parse(rawInput)
    return service.importMemory(input)
  })

  ipc.handle('aiMemory:runMaintenance', (_event, rawInput: unknown) => {
    const input = aiMemoryMaintenanceInputSchema.parse(rawInput)
    return service.runMaintenance(input.workspace, input.project, input.action)
  })

  ipc.handle('aiMemory:runSetup', (_event, rawInput: unknown) => {
    const input = aiMemorySetupInputSchema.parse(rawInput)
    return service.runSetup(input.action)
  })

  ipc.handle('aiMemory:pickPath', async (event, rawInput: unknown): Promise<string | null> => {
    const input = aiMemoryPickPathInputSchema.parse(rawInput)
    const ownerWindow = BrowserWindow.fromWebContents(event.sender) ?? undefined
    if (input.mode === 'save-file') {
      const result = ownerWindow
        ? await dialog.showSaveDialog(ownerWindow, {
            title: input.title,
            defaultPath: input.defaultPath,
            filters: input.filters
          })
        : await dialog.showSaveDialog({
            title: input.title,
            defaultPath: input.defaultPath,
            filters: input.filters
          })
      return result.canceled ? null : (result.filePath ?? null)
    }

    const properties: ('openFile' | 'openDirectory' | 'createDirectory')[] =
      input.mode === 'open-directory' ? ['openDirectory', 'createDirectory'] : ['openFile']
    const result = ownerWindow
      ? await dialog.showOpenDialog(ownerWindow, {
          title: input.title,
          defaultPath: input.defaultPath,
          filters: input.filters,
          properties
        })
      : await dialog.showOpenDialog({
          title: input.title,
          defaultPath: input.defaultPath,
          filters: input.filters,
          properties
        })
    return result.canceled ? null : (result.filePaths[0] ?? null)
  })
}
