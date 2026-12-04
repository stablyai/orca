import type { LayoutApplyOrigin } from '@/runtime/workspace-layout/server/server-layout-apply-routes'
import type {
  LayoutApplyReply,
  LayoutCommandResult
} from '../../../../../shared/workspace-layout/workspace-layout-command-types'

/** `call_failed`: the call threw, and a thrown write is rolled back. */
export type WindowRefusalCode = Extract<LayoutApplyReply, { ok: false }>['code'] | 'call_failed'

export type LayoutApplyHandlers = {
  apply: (result: LayoutCommandResult, origin: LayoutApplyOrigin) => void
  asToday: () => void
  refused?: (code: WindowRefusalCode) => void
  /** The window already drew the change: frames keep its tabs as drawn until the answer is in. */
  drawn?: true
}
