import type { PhoneBot } from '../core/host-bots-operations'

export const triage: PhoneBot = {
  id: 'b1',
  name: 'Triage',
  folder: 'triage',
  folderWorkspaceId: 'fw-1',
  avatar: null,
  paused: false,
  agent: 'claude',
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: null
}
