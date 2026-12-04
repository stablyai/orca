import { memo, useEffect } from 'react'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { sortNativeChatSessionOptions } from '../../../../../../../shared/native-chat/input/session-options/native-chat-session-option-snapshot'
import type {
  SessionOptionDescriptor,
  SessionOptionsSurface,
  SessionOptionValue
} from '../../../../../../../shared/native-chat/input/native-chat-session-options'
import type { NativeChatOptionPickerRequest } from './native-chat-option-picker-request'
import { runSessionOptionSurfaceCall } from './native-chat-session-option-surface-call'
import type { NativeChatHarnessSwitchControl } from '../structured/use-native-chat-harness-switch'
import { useNativeChatViewGuard } from '../../../pane/ownership/native-chat-view-memory'
import { applyNativeChatModelPreset } from './native-chat-model-presets'
import { NativeChatSessionOptionPopover } from './NativeChatSessionOptionPopover'

export type NativeChatSessionOptionPickersProps = {
  surface: SessionOptionsSurface | null
  snapshot: SessionOptionDescriptor[]
  isWorking: boolean
  presetScope?: string
  pickerRequest?: NativeChatOptionPickerRequest | null
  /** Where focus lands after a visit that changed something; see `useNativeChatPickerFocusReturn`. */
  focusComposer?: () => void
  /** Present on structured chats that can switch harnesses in place. */
  harnessSwitch?: NativeChatHarnessSwitchControl | null
  /** Fixtures only: open the popover on initial mount. */
  defaultOpen?: boolean
}

/** A descriptor write in flight; its value shows until it settles. */
type PendingPick = { id: string; value?: SessionOptionValue }
const NO_PENDING_PICKS: ReadonlyMap<string, PendingPick> = new Map()

// Show pending picks in place while open; refusal restores the host snapshot.
function withPendingValue(
  descriptor: SessionOptionDescriptor,
  pending: PendingPick | null
): SessionOptionDescriptor {
  if (pending?.id !== descriptor.id) {
    return descriptor
  }
  const { kind } = descriptor
  if (kind.type === 'select' && typeof pending.value === 'string') {
    return {
      ...descriptor,
      valueSource: 'dispatched',
      kind: { ...kind, currentValue: pending.value }
    }
  }
  if (kind.type === 'boolean' && typeof pending.value === 'boolean') {
    return {
      ...descriptor,
      valueSource: 'dispatched',
      kind: { ...kind, currentValue: pending.value }
    }
  }
  return descriptor
}

function NativeChatSessionOptionPickersInner({
  surface,
  snapshot,
  isWorking,
  presetScope,
  pickerRequest,
  focusComposer,
  harnessSwitch,
  defaultOpen
}: NativeChatSessionOptionPickersProps): React.JSX.Element | null {
  useUiLanguageRevision()
  // Kept with the chat tab: a view released while a pick is being set returns still showing it pending.
  const [pending, setPending] = useNativeChatViewGuard('session-option-picks', NO_PENDING_PICKS)
  // Consume requests even without a usable picker so composer remounts cannot reopen them.
  useEffect(() => pickerRequest?.consume(), [pickerRequest])
  const reportedModel = snapshot.find((descriptor) => descriptor.category === 'model')
  if (!surface || !reportedModel) {
    return null
  }
  const model = withPendingValue(reportedModel, pending.get(reportedModel.id) ?? null)
  const options = sortNativeChatSessionOptions(snapshot)
    .filter((descriptor) => descriptor.id !== 'interactionMode')
    .map((descriptor) => withPendingValue(descriptor, pending.get(descriptor.id) ?? null))

  const markPending = (id: string) => (pick: PendingPick | null) => {
    setPending((current) => {
      const next = new Map(current)
      if (pick === null) {
        next.delete(id)
      } else {
        next.set(id, pick)
      }
      // Back at the empty default, the kept entry is deleted.
      return next.size === 0 ? NO_PENDING_PICKS : next
    })
  }

  return (
    <div className="flex min-w-0 items-center text-chat-foreground-faint">
      <NativeChatSessionOptionPopover
        presetScope={presetScope}
        onApplyPreset={(preset) => applyNativeChatModelPreset(surface, preset, isWorking)}
        demandModelCatalog={surface.demandModelCatalog}
        cliUpdate={surface.cliUpdate}
        model={model}
        options={options}
        isWorking={isWorking}
        pendingIds={new Set(pending.keys())}
        request={pickerRequest ?? null}
        harnessSwitch={harnessSwitch}
        defaultOpen={defaultOpen}
        onSet={(descriptor, value) =>
          runSessionOptionSurfaceCall(
            { id: descriptor.id, value },
            markPending(descriptor.id),
            () => surface.setOption(descriptor.id, value)
          )
        }
        onAction={(descriptor) =>
          runSessionOptionSurfaceCall({ id: descriptor.id }, markPending(descriptor.id), () =>
            surface.invokeAction(descriptor.id)
          )
        }
        focusComposer={focusComposer}
      />
    </div>
  )
}

export const NativeChatSessionOptionPickers = memo(NativeChatSessionOptionPickersInner)
