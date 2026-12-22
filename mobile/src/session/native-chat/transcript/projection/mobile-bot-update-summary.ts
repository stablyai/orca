// What a folded group of bot updates says on its one row: who it is from, how many, and whether any
// run didn't finish. Read from the members alone, so the row never mounts them.
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import type { AutomationResultNote } from '../../../../../../src/shared/bots/bot-automation-result-note'
import {
  automationRunMark,
  type AutomationRowMark
} from '../../../../../../src/shared/automations/automation-chat-row'
import { nativeChatBotUpdateLine } from '../../../../../../src/shared/native-chat/transcript/bot-chat/native-chat-bot-update-line'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { nativeChatNoticeBlock } from '../../../../../../src/shared/native-chat/transcript/notices/native-chat-notice'
import type { MobileBotUpdateGroup } from './mobile-bot-update-groups'

export type MobileBotUpdateSummary =
  | {
      kind: 'automation'
      name: string
      mark: AutomationRowMark
      runs: number
      unfinished: number
    }
  | { kind: 'agent'; name: string; count: number }
  | { kind: 'mixed'; count: number }

export function mobileBotAutomationResult(row: NativeChatMessage): AutomationResultNote | null {
  const notice = row.role === 'system' ? nativeChatNoticeBlock(row.blocks) : undefined
  return notice?.automationResult ?? null
}

/** Every event a row stands for: a merged row holds a burst of mail. */
export function mobileBotUpdateCount(group: MobileBotUpdateGroup): number {
  return group.updates.reduce((n, row) => n + 1 + (row.mergedEvents?.length ?? 0), 0)
}

export function mobileBotUpdateSummary(
  group: MobileBotUpdateGroup,
  t: Translate
): MobileBotUpdateSummary {
  const count = mobileBotUpdateCount(group)
  const newest = group.updates[group.updates.length - 1]!
  if (group.source?.startsWith('automation:')) {
    const result = mobileBotAutomationResult(newest)
    const run = group.updates.findLast((row) => row.automationRun)?.automationRun
    const name =
      result?.automationName ??
      group.updates.map((row) => mobileBotAutomationResult(row)?.automationName).find(Boolean) ??
      run?.automation.name ??
      ''
    const trigger = group.updates.map(mobileBotAutomationResult).find(Boolean)?.trigger
    return {
      kind: 'automation',
      name,
      mark: run && !trigger ? automationRunMark(run) : trigger === 'event' ? 'event' : 'schedule',
      runs: group.updates.length,
      unfinished: group.updates.filter(
        (row) => mobileBotAutomationResult(row)?.outcome === 'couldNotFinish'
      ).length
    }
  }
  const name = group.source?.startsWith('agent:') ? nativeChatBotUpdateLine(newest, t).sender : null
  return name ? { kind: 'agent', name, count } : { kind: 'mixed', count }
}
