import type { HandlerGroup } from '../dispatch/handler-group-manifest'
import { HOST_DOCTOR_HANDLER } from './host-doctor'
import { HOST_MEM_HANDLERS } from './host-mem'
import { HOST_UPDATE_HANDLER } from './host-update'

// Maintenance of the machine Orca runs on: memory lease, package updates, a health report.
export const HOST_MAINTENANCE_HANDLERS: Record<string, (typeof HOST_MEM_HANDLERS)[string]> = {
  ...HOST_MEM_HANDLERS,
  'host update': HOST_UPDATE_HANDLER,
  'host doctor': HOST_DOCTOR_HANDLER
}

export const HOST_MAINTENANCE_HANDLER_GROUPS: readonly HandlerGroup[] = [
  {
    name: 'host-maintenance',
    keys: [
      'host mem',
      'host mem burst',
      'host mem hold',
      'host mem revert',
      'host update',
      'host doctor'
    ],
    load: async () => (await import('./host-maintenance.js')).HOST_MAINTENANCE_HANDLERS
  }
]
