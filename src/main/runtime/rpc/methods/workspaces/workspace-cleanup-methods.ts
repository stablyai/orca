import { WORKSPACE_CLEANUP_RUNNER_METHODS } from './workspace-cleanup-runner-methods'
import { WORKSPACE_CLEANUP_STORAGE_METHODS } from './workspace-cleanup-storage-methods'

export const WORKSPACE_CLEANUP_METHODS = [
  ...WORKSPACE_CLEANUP_RUNNER_METHODS,
  ...WORKSPACE_CLEANUP_STORAGE_METHODS
]
