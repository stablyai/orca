import { useContext, useEffect, useRef } from 'react'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { NativeChatViewTabContext } from '../../../pane/ownership/native-chat-view-memory'

import type { SessionOptionDescriptor } from '../../../../../../../shared/native-chat/input/native-chat-session-options'
import { effortSliderLevels, isDefaultEffortLevel } from './native-chat-effort-levels'

export function useCodexEffortShortcuts({
  snapshot,
  enabled,
  isWorking,
  setEffort
}: {
  snapshot: readonly SessionOptionDescriptor[]
  enabled: boolean
  isWorking: boolean
  setEffort: (descriptor: SessionOptionDescriptor, value: string) => Promise<boolean>
}) {
  const viewTab = useContext(NativeChatViewTabContext)
  const session = JSON.stringify([viewTab?.tabId, viewTab?.conversation])
  const modelValue = snapshot.find((descriptor) => descriptor.category === 'model')?.kind
    .currentValue
  const queue = useRef<{ session: string; model: string; target: string } | null>(null)
  useEffect(
    () => () => {
      queue.current = null
    },
    []
  )
  useEffect(() => {
    if (
      !enabled ||
      (queue.current && (queue.current.session !== session || queue.current.model !== modelValue))
    ) {
      queue.current = null
    }
  }, [enabled, session, modelValue])
  const readContext = useLatestHandler(() => ({ snapshot, enabled, session, isWorking, setEffort }))
  const drain = useLatestHandler(
    async (entry: NonNullable<typeof queue.current>, first: string) => {
      let sent = first
      while (queue.current === entry) {
        const context = readContext()
        const effort = context.snapshot.find((descriptor) => descriptor.id === 'effort')
        const model = context.snapshot.find((descriptor) => descriptor.category === 'model')
        if (
          !context.enabled ||
          !effort ||
          effort.action ||
          effort.kind.type !== 'select' ||
          context.session !== entry.session ||
          model?.kind.currentValue !== entry.model ||
          !effort.kind.choices.some((choice) => choice.value === sent) ||
          (context.isWorking && effort.transport !== 'agent-session')
        ) {
          queue.current = null
          return
        }
        const success = await context.setEffort(effort, sent)
        if (queue.current !== entry) {
          return
        }
        if (!success || entry.target === sent) {
          queue.current = null
          return
        }
        sent = entry.target
      }
    }
  )
  const step = useLatestHandler((direction: -1 | 1, repeat: boolean): boolean => {
    const effort = snapshot.find((descriptor) => descriptor.id === 'effort')
    if (
      !effort ||
      effort.valueSource === 'unknown' ||
      (!effort.settable && !queue.current) ||
      effort.action ||
      effort.kind.type !== 'select' ||
      (isWorking && effort.transport !== 'agent-session')
    ) {
      return false
    }
    const { stops } = effortSliderLevels(effort.kind.choices)
    const levels = stops.filter((choice) => !isDefaultEffortLevel(choice))
    if (levels.length === 0) {
      return false
    }
    const model = snapshot.find((descriptor) => descriptor.category === 'model')
    if (!model || typeof model.kind.currentValue !== 'string') {
      return false
    }
    const existing = queue.current
    if (existing && (existing.session !== session || existing.model !== model.kind.currentValue)) {
      queue.current = null
    }
    const current = queue.current?.target ?? effort.kind.currentValue
    const index = levels.findIndex((choice) => choice.value === current)
    if (
      index === -1 &&
      !effort.kind.choices.some(
        (choice) => choice.value === current && isDefaultEffortLevel(choice)
      )
    ) {
      return false
    }
    const next = levels[Math.min(levels.length - 1, Math.max(0, index + direction))]
    if (!repeat && next && next.value !== current) {
      if (queue.current) {
        queue.current.target = next.value
      } else {
        const entry = { session, model: model.kind.currentValue, target: next.value }
        queue.current = entry
        void drain(entry, next.value)
      }
    }
    return true
  })
  return { step, busy: () => queue.current !== null }
}
