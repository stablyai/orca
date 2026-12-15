import { BoundedMap } from '../../../../shared/collections/bounded-map'
import { claudeText, claudeRecord } from './claude-structured-item-translation'
import { isRootClaudeFrame } from '../turns/claude-turn-opening'
export class ClaudeRefusalDetails {
  private readonly refusalIds = new BoundedMap<string, string>({ maxEntries: 32 })
  constructor(private readonly enabled: () => boolean | undefined) {}
  /** Classify without recording it as shown; a caller that keeps the row must write it. */
  foldsNoFallbackNotice(message: Record<string, unknown>): boolean {
    if (
      message.type !== 'system' ||
      message.subtype !== 'model_refusal_no_fallback' ||
      !isRootClaudeFrame(message) ||
      !this.enabled()
    ) {
      return false
    }
    const user = claudeText(message.refused_user_message_uuid)
    const id = claudeText(message.request_id)
    if (user && id) {
      this.refusalIds.set(user, id)
    }
    return true
  }

  detail(message: Record<string, unknown>, text: string) {
    if (
      !isRootClaudeFrame(message) ||
      typeof message.error !== 'string' ||
      claudeRecord(message.message)?.stop_reason !== 'refusal' ||
      !this.enabled()
    ) {
      return null
    }
    const user = claudeText(message.user_message_uuid)
    const id = user ? this.refusalIds.get(user) : undefined
    return id ? `${text}\nRequest ID: ${id}` : text
  }
}
