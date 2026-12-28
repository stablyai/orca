import { useContext, useRef, useState } from 'react'
import type { SessionOptionsSurface } from '../../../../../../src/shared/native-chat/input/native-chat-session-options'
import { HostAgentCliUpdateFailureSheet } from '../../../../host-screen/identity/updates/HostAgentCliUpdateFailureSheet'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useMobileCopyFeedback } from '../../../../platform/clipboard/use-mobile-copy-feedback'
import { MobileNativeChatNoticeContext } from '../../transcript/notices/mobile-native-chat-notice-context'
import type { resolvePickerLists } from './MobileNativeChatHarnessSwitchSection'
import type {
  MobileHarnessSwitchPickerContext,
  MobileHarnessSwitchPickerData
} from './use-mobile-harness-switch-picker'
import { useMobileModelCliUpdate } from './use-mobile-model-cli-update'

/** The picker's CLI update, and the sheet with a failed one's output, which takes the picker's place. */
export function useMobileModelCliUpdateSheet(args: {
  lists: ReturnType<typeof resolvePickerLists>
  modelView: boolean
  context: MobileHarnessSwitchPickerContext | null | undefined
  pickerData: MobileHarnessSwitchPickerData | null
  optionSurface: SessionOptionsSurface | undefined
  onClosePicker: () => void
  onOpenPicker: (page: string) => void
}) {
  const { lists, optionSurface, pickerData, onClosePicker, onOpenPicker } = args
  const t = useMobileTranslation()
  const { toast } = useContext(MobileNativeChatNoticeContext)
  const { copyText, copiedText, copyAnnouncement } = useMobileCopyFeedback()
  const cliUpdate = useMobileModelCliUpdate({
    agent: lists.selectedAgent,
    context: args.context,
    listShown: args.modelView,
    relist: lists.switchingTarget ? pickerData?.relistTarget : optionSurface?.demandModelCatalog
  })
  // iOS presents one sheet at a time, so each opens once the other has closed.
  const [shown, setShown] = useState(false)
  const next = useRef<'failure' | 'models' | null>(null)
  return {
    cliUpdate,
    openFailure: (): void => {
      next.current = 'failure'
      onClosePicker()
    },
    /** Call once the picker has closed; true when the failure sheet takes its place. */
    followPicker: (): boolean => {
      const follows = next.current === 'failure' && cliUpdate?.failure != null
      next.current = null
      setShown(follows)
      return follows
    },
    sheet: (
      <>
        {copyAnnouncement}
        <HostAgentCliUpdateFailureSheet
          failure={shown ? (cliUpdate?.failure ?? null) : null}
          hostName={cliUpdate?.hostName ?? ''}
          online={cliUpdate?.online === true}
          onClose={() => setShown(false)}
          onAfterClose={() => {
            setShown(false)
            if (next.current === 'models' && lists.model) {
              onOpenPicker(lists.model.id)
            }
            next.current = null
          }}
          copiedCommand={copiedText}
          onCopy={(command) =>
            void copyText(command, () =>
              toast?.(t('host.updates.commandNotCopied', 'Couldn’t copy the command'))
            )
          }
          onTryAgain={() => {
            next.current = 'models'
            setShown(false)
            cliUpdate?.start()
          }}
        />
      </>
    )
  }
}
