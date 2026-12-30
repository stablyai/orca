import type { WebContents } from 'electron'
import { senderIs } from '../window/app-window-registry'

const ACTIVITY_WINDOW_RUNTIME_METHODS: ReadonlySet<string> = new Set([
  'layout.subscribe',
  'agentSession.subscribeStatus',
  'bots.list',
  'bots.activity',
  'bots.access.list',
  'bots.access.decide',
  'bots.upNext.unseen',
  'bots.upNext.seen',
  'bots.items.owner.list',
  'bots.items.owner.show',
  'bots.items.owner.opened',
  'bots.items.owner.mark',
  'bots.items.owner.comment',
  'bots.items.owner.snooze',
  'bots.items.owner.status',
  'bots.items.owner.reassign',
  'pairedServerAsks.list',
  'pairedServerAsks.servers',
  // A bot item's linked wait and worker offer Cancel and Stop in the list too.
  'automation.delete',
  'orchestration.workerStop'
])

export function assertActivityWindowRuntimeMethod(sender: WebContents, method: unknown): void {
  if (
    senderIs(sender, 'activity') &&
    (typeof method !== 'string' || !ACTIVITY_WINDOW_RUNTIME_METHODS.has(method))
  ) {
    throw new Error('Runtime method is not available to the Activity window')
  }
}
