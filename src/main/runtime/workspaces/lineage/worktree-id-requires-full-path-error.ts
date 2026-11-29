export class WorktreeIdRequiresFullPathError extends Error {
  readonly code = 'worktree_id_requires_full_path'

  constructor() {
    super(
      'Worktree id selectors must use the full <repo-id>::<path> value. Use the id from `kairo worktree list --json`, or target by path:<path>, branch:<branch>, or issue:<number>.'
    )
  }
}
