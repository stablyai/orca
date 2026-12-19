type JumpToBot = (index: number) => void

// Each renderer publishes its own list and search results, including popped-out windows.
const targets: { list?: JumpToBot; search?: JumpToBot } = {}

export function setBotNumberShortcutTarget(
  slot: keyof typeof targets,
  jump: JumpToBot
): () => void {
  targets[slot] = jump
  return () => {
    if (targets[slot] === jump) {
      delete targets[slot]
    }
  }
}

export function activateBotNumberShortcut(index: number): void {
  const jump = targets.search ?? targets.list
  jump?.(index)
}
