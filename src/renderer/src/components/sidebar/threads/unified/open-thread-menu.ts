export function openThreadMenu(button: Element): void {
  const { right, bottom } = button.getBoundingClientRect()
  button.dispatchEvent(
    new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      button: 2,
      clientX: right,
      clientY: bottom
    })
  )
}
