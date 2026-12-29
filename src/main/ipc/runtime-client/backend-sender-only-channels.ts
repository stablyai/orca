import { BACKEND_EMULATOR_PUSHES } from '#shared/backend/backend-emulator-ipc-channels'
import { BACKEND_FILESYSTEM_HOST_SEND_CHANNELS } from '../../../shared/backend/backend-filesystem-ipc-channels'
import { BACKEND_NOTEBOOK_HOST_SEND_CHANNELS } from '../../../shared/backend/backend-notebook-ipc-channels'
import { BACKEND_SKILLS_HOST_SEND_CHANNELS } from '../../../shared/backend/backend-skills-ipc-channels'
import { BACKEND_WINDOW_RELAY_WINDOW_SEND_CHANNELS } from '#shared/backend/backend-window-relay-channels'
export const SENDER_ONLY_HOST_SEND_CHANNELS = new Set<string>([
  'orcaUninstall:progress',
  'ownership:createdElsewhere',
  'repos:clone-progress',
  'projectGroups:scanNestedProgress',
  'workspaceCleanup:scanProgress',
  'workspaceSpace:progress',
  ...BACKEND_EMULATOR_PUSHES,
  ...BACKEND_FILESYSTEM_HOST_SEND_CHANNELS,
  ...BACKEND_NOTEBOOK_HOST_SEND_CHANNELS,
  ...BACKEND_SKILLS_HOST_SEND_CHANNELS,
  ...BACKEND_WINDOW_RELAY_WINDOW_SEND_CHANNELS
])
