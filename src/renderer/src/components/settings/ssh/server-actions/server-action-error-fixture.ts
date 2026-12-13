/** A host error quoting a socket path: one unbroken token wider than the dialog. */
export function hostSocketError(action: string): Error {
  return new Error(
    `${action} failed: /home/dev/.orca/runtime/69f0c1a2b3d4e5f60718293a4b5c6d7e8f90a1b2/orcad-state.server.sock: connect ECONNREFUSED`
  )
}

/** Clicks the footer's last button; labels follow the active UI language. */
export function clickDialogConfirm(): void {
  const buttons = document.querySelectorAll<HTMLButtonElement>('[data-slot="dialog-footer"] button')
  Array.from(buttons).at(-1)?.click()
}

/** Waits for the dialog's error line and throws unless it wraps inside the dialog. */
export async function expectHostErrorWraps(): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const line = document.querySelector<HTMLElement>('[role="dialog"] p.text-destructive')
    if (line) {
      if (line.scrollWidth > line.clientWidth + 1) {
        throw new Error(`Host error must wrap: ${line.scrollWidth}/${line.clientWidth}px`)
      }
      return
    }
    await new Promise((resolve) => requestAnimationFrame(resolve))
  }
  throw new Error('A failed action must show the host error')
}
