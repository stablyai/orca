import { TerminalDocumentsOpened } from '../../../../../shared/rpc-contract/terminal/terminal-unary-params'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { terminalOpenedDocuments } from '../../../terminal/open-relay/terminal-opened-documents'
import { notShared, defineMethod } from '../../core'

export const TERMINAL_OPEN_RELAY_METHODS = [
  defineMethod({
    // Called by the `open`/`xdg-open` shim in this machine's terminals; nothing else may name files to phones.
    name: 'terminal.documentsOpened',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: TerminalDocumentsOpened,
    handler: async ({ paneKey, paths }, { runtime, caller }) => {
      if (caller?.kind !== 'local-cli') {
        throw new Error('terminal_documents_opened_local_only')
      }
      const handle = runtime.getTerminalHandleForPaneKey(paneKey)
      if (!handle) {
        throw new Error('terminal_not_found')
      }
      const terminal = await runtime.parts.queries.showTerminal(handle)
      // The shim runs only in this machine's terminals; an SSH worktree's paths name another machine.
      if ((terminal.executionHostId ?? LOCAL_EXECUTION_HOST_ID) !== LOCAL_EXECUTION_HOST_ID) {
        return { announced: 0 }
      }
      const documents = await terminalOpenedDocuments(terminal.worktreePath, paths)
      for (const document of documents) {
        runtime.parts.events.notifyTerminalDocumentOpened({
          worktreeId: terminal.worktreeId,
          ...document
        })
      }
      return { announced: documents.length }
    }
  })
]
