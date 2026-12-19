import { useMobileNativeChatSteerChordPreview } from './use-mobile-native-chat-steer-chord-preview'

type ChordArgs = Omit<
  Parameters<typeof useMobileNativeChatSteerChordPreview>[0],
  'sendAlternate' | 'steerHead'
>

export function useMobileNativeChatComposerSubmit(
  args: ChordArgs & {
    editSession: boolean
    headChord?: Parameters<typeof useMobileNativeChatSteerChordPreview>[0]['steerHead']
    submitMenu: () => boolean
    handleSend: (intent?: { alternate: true }, keepFocus?: boolean) => Promise<void>
  }
) {
  const queuesAlt =
    !args.editSession && args.followUp?.offersChoice === true && args.followUp.action === 'steer'
  const steerChord = useMobileNativeChatSteerChordPreview({
    root: args.root,
    value: args.value,
    draftScopeKey: args.draftScopeKey,
    attachmentCount: args.attachmentCount,
    structured: args.structured,
    agent: args.agent,
    snapshot: args.snapshot,
    followUp: args.editSession ? null : args.followUp,
    steerHead: args.editSession ? undefined : args.headChord,
    pickerOpen: args.pickerOpen,
    sendAlternate: () => void args.handleSend({ alternate: true }, true)
  })
  const onKeyboardSubmit = (): void => {
    if (args.submitMenu()) {
      return
    }
    if (args.editSession || args.value.trim() !== '' || args.attachmentCount > 0) {
      if (queuesAlt) {
        steerChord.hold.spend()
      }
      void args.handleSend(args.editSession ? undefined : { alternate: true }, true)
      return
    }
    if (!steerChord.hold.spent()) {
      args.headChord?.run(args.followUp?.offersChoice === true)
    }
  }
  return { steerChord, onKeyboardSubmit }
}
