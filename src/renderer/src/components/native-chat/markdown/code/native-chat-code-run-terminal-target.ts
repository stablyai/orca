/** A Play run's live terminal (`data-native-chat-code-run-terminal`): its keys and pastes belong to the run. */
export function isNativeChatCodeRunTerminalTarget(target: EventTarget | null): boolean {
  return (
    target instanceof Element && target.closest('[data-native-chat-code-run-terminal]') !== null
  )
}
