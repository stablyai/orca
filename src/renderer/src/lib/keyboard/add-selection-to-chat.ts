// The desktop sidebar shortcut reaches the renderer over IPC, without a keydown.
export const ADD_SELECTION_TO_CHAT = 'orca:add-selection-to-chat'

export function tryAddSelectionToChat(): boolean {
  return !window.dispatchEvent(new Event(ADD_SELECTION_TO_CHAT, { cancelable: true }))
}
