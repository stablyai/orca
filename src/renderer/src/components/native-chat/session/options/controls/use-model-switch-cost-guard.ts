import { useCallback, useState } from 'react'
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
import { useNativeChatViewGuard } from '../../../pane/ownership/native-chat-view-memory'
import { sayNativeChatSessionOptionTranslated as say } from './native-chat-session-option-labels-text'

const NO_WARNED_MODEL_SWITCH_KEYS: ReadonlySet<string> = new Set()

async function runWithBusyGuard(
  setBusy: (busy: boolean) => void,
  clearPending: () => void,
  action: () => Promise<void>
): Promise<void> {
  setBusy(true)
  try {
    await action()
  } finally {
    setBusy(false)
    clearPending()
  }
}

async function dispatchGuardedConversationCommand(
  structuredTransport: NativeChatStructuredComposerTransport,
  command: '/compact' | '/clear'
): Promise<boolean> {
  const { accepted, error, refusedWhile } = await structuredTransport.dispatchCommand(command)
  if (!accepted) {
    structuredTransport.onError(error, refusedWhile ? { refusedWhile } : undefined)
  }
  return accepted
}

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
          onCompactBeforeSwitch: () =>
            dispatchGuardedConversationCommand(structuredTransport, '/compact')
        }
      : {}),
    ...(commands?.includes('clear')
      ? {
          onStartFreshBeforeSwitch: () =>
            dispatchGuardedConversationCommand(structuredTransport, '/clear')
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
  const [warnedKeys, setWarnedKeys] = useNativeChatViewGuard(
    'model-switch-cost-warned',
    NO_WARNED_MODEL_SWITCH_KEYS
  )
  const [pending, setPending] = useState<PendingModelSwitchWarning | null>(null)
  const [busy, setBusy] = useState(false)

  const acknowledgeWarningKey = useCallback(
    (warningKey: string | null | undefined): void => {
      if (!warningKey) {
        return
      }
      setWarnedKeys((current) => {
        if (current.has(warningKey)) {
          return current
        }
        const next = new Set(current)
        next.add(warningKey)
        return next
      })
    },
    [setWarnedKeys]
  )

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
      if (warnedKeys.has(estimate.warningKey)) {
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
    [input.contextUsage, suppressed, warnedKeys]
  )

  const handleCancel = useCallback((): void => {
    setPending(null)
  }, [])

  const handleContinue = useCallback(
    (suppressFuture: boolean): void => {
      if (!pending) {
        return
      }
      acknowledgeWarningKey(pending.estimate.warningKey)
      persistSuppression(suppressFuture)
      const { descriptor, value } = pending
      setPending(null)
      input.onCommit(descriptor, value)
    },
    [acknowledgeWarningKey, input, pending, persistSuppression]
  )

  const handleCompactFirst = useCallback(
    async (suppressFuture: boolean): Promise<void> => {
      if (!pending || !input.onCompactBeforeSwitch) {
        return
      }
      persistSuppression(suppressFuture)
      const compactAction = input.onCompactBeforeSwitch
      await runWithBusyGuard(
        setBusy,
        () => setPending(null),
        async () => {
          await compactAction()
        }
      )
    },
    [input, pending, persistSuppression]
  )

  const handleStartFresh = useCallback(
    async (suppressFuture: boolean): Promise<void> => {
      if (!pending || !input.onStartFreshBeforeSwitch) {
        return
      }
      persistSuppression(suppressFuture)
      const { descriptor, value, estimate } = pending
      const clearAction = input.onStartFreshBeforeSwitch
      await runWithBusyGuard(
        setBusy,
        () => setPending(null),
        async () => {
          const cleared = await clearAction()
          if (cleared !== false) {
            acknowledgeWarningKey(estimate.warningKey)
            input.onCommit(descriptor, value)
          }
        }
      )
    },
    [acknowledgeWarningKey, input, pending, persistSuppression]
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
