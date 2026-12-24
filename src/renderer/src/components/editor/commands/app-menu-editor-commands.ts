export type AppMenuEditorCommand = 'undo' | 'redo' | 'select-all'

type AppMenuEditorCommandProvider = (command: AppMenuEditorCommand) => boolean

const providers: AppMenuEditorCommandProvider[] = []

export function registerAppMenuEditorCommandProvider(
  provider: AppMenuEditorCommandProvider
): () => void {
  providers.push(provider)
  return () => {
    const index = providers.lastIndexOf(provider)
    if (index !== -1) {
      providers.splice(index, 1)
    }
  }
}

/** True when a focused editor applied the command and native editing must not also run. */
export function runFocusedAppMenuEditorCommand(command: AppMenuEditorCommand): boolean {
  for (const provider of providers) {
    if (provider(command)) {
      return true
    }
  }
  return false
}

type MonacoMenuEditor = {
  hasTextFocus: () => boolean
  trigger: (source: string, handlerId: string, payload: null) => void
}

export function claimMonacoAppMenuCommand(
  editor: MonacoMenuEditor,
  command: AppMenuEditorCommand
): boolean {
  if (!editor.hasTextFocus()) {
    return false
  }
  editor.trigger('app-menu', command === 'select-all' ? 'editor.action.selectAll' : command, null)
  return true
}
