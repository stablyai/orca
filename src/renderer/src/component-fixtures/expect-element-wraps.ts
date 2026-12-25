/** Waits for the element and throws unless its text wraps inside it. */
export async function expectElementWraps(
  find: () => Element | null | undefined,
  label: string
): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const node = find()
    if (node) {
      if (node.scrollWidth > node.clientWidth + 1) {
        throw new Error(`${label} overflows: ${node.scrollWidth}/${node.clientWidth}px`)
      }
      return
    }
    await new Promise((resolve) => requestAnimationFrame(resolve))
  }
  throw new Error(`${label} did not render`)
}
