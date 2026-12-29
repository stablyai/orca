type FileExplorerPathMove = { worktreeId: string; fromPath: string; toPath: string }

const listeners = new Set<(move: FileExplorerPathMove) => void>()

export function notifyFileExplorerPathMove(move: FileExplorerPathMove): void {
  for (const listener of listeners) {
    listener(move)
  }
}

export function onFileExplorerPathMove(listener: (move: FileExplorerPathMove) => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
