import { ipcMain } from 'electron'
import type {
  LspCompletionResult,
  LspDocumentChange,
  LspDocumentContext,
  LspDocumentIdentity,
  LspHover,
  LspLocation,
  LspReferenceRequestContext,
  LspRequestContext,
  LspServerStatus
} from '../../shared/lsp-types'
import { lspService, type LspServiceStats } from '../lsp/lsp-service'
import type { Store } from '../persistence/loading-store/store'
import { resolveRegisteredWorktreePath } from './worktrees/removal/registered-worktree-roots-cache'

export function registerLspHandlers(store: Store): void {
  // Language servers run project code; only start one at the root of a registered repo or worktree.
  lspService.setWorkspaceRootAuthorizer(async (worktreePath) => {
    await resolveRegisteredWorktreePath(worktreePath, store)
  })

  ipcMain.handle('lsp:getStatus', (_event, args: LspDocumentIdentity): Promise<LspServerStatus> => {
    return lspService.getStatus(args)
  })

  ipcMain.handle('lsp:retryServer', (_event, args: LspDocumentIdentity): Promise<void> => {
    return lspService.retryServer(args)
  })

  ipcMain.handle(
    'lsp:openDocument',
    (_event, args: LspDocumentContext): Promise<LspServerStatus> => {
      return lspService.openDocument(args)
    }
  )

  ipcMain.handle('lsp:changeDocument', (_event, args: LspDocumentChange): Promise<void> => {
    return lspService.changeDocument(args)
  })

  ipcMain.handle(
    'lsp:closeDocument',
    (_event, args: Omit<LspDocumentChange, 'content'>): Promise<void> => {
      return lspService.closeDocument(args)
    }
  )

  ipcMain.handle(
    'lsp:completion',
    (_event, args: LspRequestContext): Promise<LspCompletionResult | null> => {
      return lspService.completion(args)
    }
  )

  ipcMain.handle('lsp:hover', (_event, args: LspRequestContext): Promise<LspHover | null> => {
    return lspService.hover(args)
  })

  ipcMain.handle('lsp:definition', (_event, args: LspRequestContext): Promise<LspLocation[]> => {
    return lspService.definition(args)
  })

  ipcMain.handle(
    'lsp:references',
    (_event, args: LspReferenceRequestContext): Promise<LspLocation[]> => {
      return lspService.references(args)
    }
  )

  ipcMain.handle('lsp:getStats', (): LspServiceStats => {
    return lspService.getStats()
  })
}
