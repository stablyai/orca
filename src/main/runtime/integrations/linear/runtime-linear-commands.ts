import { RuntimeLinearBrowseCommands } from './runtime-linear-browse-commands'
import type { RuntimeLinearCommandPorts } from './runtime-linear-command-base'
import { RuntimeLinearCommentCommands } from './runtime-linear-comment-commands'
import { RuntimeLinearConnectionCommands } from './runtime-linear-connection-commands'
import { RuntimeLinearIssueCommands } from './runtime-linear-issue-commands'
import { RuntimeLinearReadCommands } from './runtime-linear-read-commands'
import { RuntimeLinearSaveCommands } from './runtime-linear-save-commands'
import { RuntimeLinearStateCommands } from './runtime-linear-state-commands'
import { RuntimeLinearTaskFieldCommands } from './runtime-linear-task-field-commands'

export type RuntimeLinearCommands = {
  connection: RuntimeLinearConnectionCommands
  browse: RuntimeLinearBrowseCommands
  issues: RuntimeLinearIssueCommands
  read: RuntimeLinearReadCommands
  save: RuntimeLinearSaveCommands
  taskFields: RuntimeLinearTaskFieldCommands
  state: RuntimeLinearStateCommands
  comments: RuntimeLinearCommentCommands
}

export function createRuntimeLinearCommands(
  ports: RuntimeLinearCommandPorts
): RuntimeLinearCommands {
  return {
    connection: new RuntimeLinearConnectionCommands(),
    browse: new RuntimeLinearBrowseCommands(),
    issues: new RuntimeLinearIssueCommands(),
    read: new RuntimeLinearReadCommands(ports),
    save: new RuntimeLinearSaveCommands(ports),
    taskFields: new RuntimeLinearTaskFieldCommands(ports),
    state: new RuntimeLinearStateCommands(ports),
    comments: new RuntimeLinearCommentCommands(ports)
  }
}
