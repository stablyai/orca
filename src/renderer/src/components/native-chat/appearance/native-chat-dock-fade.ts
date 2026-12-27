/** The height in px of an element's end fade (`--native-chat-dock-fade`); text under it is dimmed. */
export function nativeChatDockFade(element: Element): number {
  return (
    Number.parseFloat(getComputedStyle(element).getPropertyValue('--native-chat-dock-fade')) || 0
  )
}
