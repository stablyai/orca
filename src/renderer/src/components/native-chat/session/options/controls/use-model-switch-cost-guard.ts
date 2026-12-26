import { useCallback, useRef, useState } from 'react'
import {
  estimateModelSwitchCost,
  type ModelSwitchCostEstimate
} from '#shared/native-chat/model-switch-cost'
import type { NativeChatContextUsageSummary } from '#shared/native-chat/native-chat-context-usage-summary'
import type {
  SessionOptionDescriptor,
  SessionOptionValue
} from '#shared/native-chat/input/native-chat-session-options'
import { nativeChatSessionChoiceLabel } from '#shared/native-chat/input/session-options/native-chat-session-option-labels'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import type { NativeChatStructuredComposerTransport } from '../../../composer/submit/native-chat-structured-composer-transport'
import { sayNativeChatSessionOptionTranslated as say } from './native-chat-session-option-labels-text'

export function buildModelSwitchConversationActions(
  structuredTransport: NativeChatStructuredComposerTransport | null | undefined
): {
  onCompactBeforeSwitch?: () => Promise<boolean>
  onStartFreshBeforeSwitch?: () => Promise<boolean>
} {
  if (!structuredTransport) {
    return {}
  }
  const commands = structuredTransport.conversationCommands
  return {
    ...(commands?.includes('compact')
      ? {
          onCompactBeforeSwitch: async () =>
            (await structuredTransport.dispatchCommand('/compact')).accepted
        }
      : {}),
    ...(commands?.includes('clear')
      ? {
          onStartFreshBeforeSwitch: async () =>
            (await structuredTransport.dispatchCommand('/clear')).accepted
        }
      : {})
  }
}

export type PendingModelSwitchWarning = {
  descriptor: SessionOptionDescriptor
  value: string
  targetModelLabel: string
  estimate: ModelSwitchCostEstimate
}

export function useModelSwitchCostGuard(input: {
  contextUsage?: NativeChatContextUsageSummary | null
  onCommit: (descriptor: SessionOptionDescriptor, value: SessionOptionValue) => void
  onCompactBeforeSwitch?: () => Promise<boolean> | void
  onStartFreshBeforeSwitch?: () => Promise<boolean> | void
}) {
  const suppressed = useAppStoreKey(
    'settings',
    (settings) => settings?.suppressExpensiveModelSwitchWarning === true
  )
  const updateSettings = appStoreActions.updateSettings
  const warnedKeysRef = useRef<Set<string>>(new Set())
  const [pending, setPending] = useState<PendingModelSwitchWarning | null>(null)
  const [busy, setBusy] = useState(false)

  const persistSuppression = useCallback(
    (suppressFuture: boolean): void => {
      if (suppressFuture && !suppressed) {
        void updateSettings({ suppressExpensiveModelSwitchWarning: true })
      }
    },
    [suppressed, updateSettings]
  )

  const interceptModelPick = useCallback(
    (descriptor: SessionOptionDescriptor, value: SessionOptionValue): boolean => {
      if (descriptor.category !== 'model' || typeof value !== 'string' || suppressed) {
        return false
      }
      const promptTokens = input.contextUsage?.usedTokens ?? null
      if (!promptTokens || promptTokens <= 0) {
        return false
      }
      const currentModel =
        descriptor.fallbackModel ??
        (descriptor.kind.type === 'select' ? descriptor.kind.currentValue : undefined)
      const estimate = estimateModelSwitchCost({
        promptTokens,
        fromModelId: currentModel,
        targetModelId: value,
        billingKind: input.contextUsage?.sessionSpend?.billingKind
      })
      if (!estimate.shouldWarn || !estimate.warningKey) {
        return false
      }
      if (warnedKeysRef.current.has(estimate.warningKey)) {
        return false
      }
      const choice =
        descriptor.kind.type === 'select'
          ? descriptor.kind.choices.find((entry) => entry.value === value)
          : undefined
      const targetModelLabel = choice ? nativeChatSessionChoiceLabel(choice, say) : value
      setPending({ descriptor, value, targetModelLabel, estimate })
      return true
    },
    [input.contextUsage, suppressed]
  )

  const handleCancel = useCallback((): void => {
    setPending(null)
  }, [])

  const handleContinue = useCallback(
    (suppressFuture: boolean): void => {
      if (!pending) {
        return
      }
      if (pending.estimate.warningKey) {
        warnedKeysRef.current.add(pending.estimate.warningKey)
      }
      persistSuppression(suppressFuture)
      const { descriptor, value } = pending
      setPending(null)
      input.onCommit(descriptor, value)
    },
    [input, pending, persistSuppression]
  )

  const handleCompactFirst = useCallback(
    async (suppressFuture: boolean): Promise<void> => {
      if (!pending || !input.onCompactBeforeSwitch) {
        return
      }
      persistSuppression(suppressFuture)
      setBusy(true)
      try {
        await input.onCompactBeforeSwitch()
      } finally {
        setBusy(false)
        setPending(null)
      }
    },
    [input, pending, persistSuppression]
  )

  const handleStartFresh = useCallback(
    async (suppressFuture: boolean): Promise<void> => {
      if (!pending || !input.onStartFreshBeforeSwitch) {
        return
      }
      if (pending.estimate.warningKey) {
        warnedKeysRef.current.add(pending.estimate.warningKey)
      }
      persistSuppression(suppressFuture)
      const { descriptor, value } = pending
      setBusy(true)
      try {
        const cleared = await input.onStartFreshBeforeSwitch()
        if (cleared !== false) {
          input.onCommit(descriptor, value)
        }
      } finally {
        setBusy(false)
        setPending(null)
      }
    },
    [input, pending, persistSuppression]
  )

  return {
    pending,
    busy,
    interceptModelPick,
    handleCancel,
    handleContinue,
    handleCompactFirst,
    handleStartFresh
  }
}
