import type { LinkedPluginTask } from '../../../../../shared/plugins/tasks/plugin-task-link'

// Why its own module: upstream keeps pending-worktree-creation.ts at max-lines, so the plugin task
// fields of a creation request are declared here and joined onto WorktreeCreationRequest.

export type PluginTaskCreationRequestFields = {
  /** Plugin task this workspace is started from; written to its metadata once it exists. */
  linkedPluginTask?: LinkedPluginTask
}
