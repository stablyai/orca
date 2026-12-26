/** `--force` help of the commands that move workers and workspaces between hosts. */
export const MOVE_COMMAND_SCOPED_FLAG_HELP: Record<string, Record<string, string>> = {
  'orchestration worker-move': {
    force: '--force                Cut a turn in progress and move now instead of queueing the move'
  },
  'orchestration host-remove': {
    force:
      '--force                Remove with its workers (app and phone only; refused from the CLI)'
  },
  'worktree move': {
    force:
      '--force                Move chats that are in a turn: the turn is cut and the agent resumes there'
  }
}
