const SHELL_COMMANDS = ['go-to-tasks', 'go-to-pipeline', 'go-to-agents', 'go-to-apps', 'open-settings']

/**
 * Commands that act on the Quibo window. A worker cannot reach it, so they travel in a status bar
 * item that is never shown; `use-quibo-shell-commands.ts` reads it.
 * @param {import('orca/worker').OrcaWorker} orca
 * @returns {(commandId: string) => Promise<void>}
 */
export function registerShellCommands(orca) {
  let lastAt = 0
  async function runInShell(commandId) {
    if (!orca.host?.has('statusBar.update')) {
      throw new Error('This version of Quibo cannot run window commands from a plugin')
    }
    // Two presses in the same millisecond must still read as two commands.
    lastAt = Math.max(Date.now(), lastAt + 1)
    await orca.host.call('statusBar.update', {
      id: 'shell-command',
      visible: false,
      text: `${commandId}@${lastAt}`
    })
  }
  for (const commandId of SHELL_COMMANDS) {
    orca.commands.register(commandId, () => runInShell(commandId))
  }
  return runInShell
}
